import { getPool } from "../db/pool";
import type { Ball, ExtraType, MatchInfo } from "@/lib/cricket/types";
import { templateCommentary } from "@/lib/commentary";

export interface MatchRow extends MatchInfo {
  status: "upcoming" | "live" | "completed";
  looping: boolean;
}

interface MatchDbRow {
  id: string;
  team_a: string;
  team_b: string;
  status: MatchRow["status"];
  overs_limit: number;
  looping: boolean;
}

interface BallDbRow {
  match_id: string;
  seq: number;
  innings: number;
  over: number;
  ball_in_over: number;
  batsman: string;
  bowler: string;
  runs: number;
  extra_type: ExtraType | null;
  extra_runs: number;
  is_legal: boolean;
  is_wicket: boolean;
  wicket_kind: string | null;
  commentary: string | null;
}

const toMatch = (r: MatchDbRow): MatchRow => ({
  id: r.id,
  teamA: r.team_a,
  teamB: r.team_b,
  status: r.status,
  oversLimit: r.overs_limit,
  looping: r.looping,
});

// A ball saved before commentary existed (or without a line) gets its built-in line worked out from its own row,
// so every ball the API shows has one. The AI's nicer line, when there is one, is stored and wins.
export const toBall = (r: BallDbRow): Ball => ({
  commentary:
    r.commentary ??
    templateCommentary({
      innings: r.innings, over: r.over, ballInOver: r.ball_in_over, batsman: r.batsman, bowler: r.bowler, runs: r.runs,
      extraType: r.extra_type, extraRuns: r.extra_runs, isWicket: r.is_wicket, wicketKind: r.wicket_kind,
    }),
  seq: r.seq,
  innings: r.innings,
  over: r.over,
  ballInOver: r.ball_in_over,
  batsman: r.batsman,
  bowler: r.bowler,
  runs: r.runs,
  extraType: r.extra_type,
  extraRuns: r.extra_runs,
  isLegal: r.is_legal,
  isWicket: r.is_wicket,
  wicketKind: r.wicket_kind,
});

// The shape sent to phones, both from the API and (soon) over the WebSocket.
export type ApiBall = Ball & { type: "ball"; matchId: string };
export const toApiBall = (matchId: string, ball: Ball): ApiBall => ({ type: "ball", matchId, ...ball });

export async function getMatch(id: string): Promise<MatchRow | null> {
  const { rows } = await getPool().query<MatchDbRow>("SELECT * FROM matches WHERE id = $1", [id]);
  return rows[0] ? toMatch(rows[0]) : null;
}

export async function listMatches(): Promise<MatchRow[]> {
  const { rows } = await getPool().query<MatchDbRow>("SELECT * FROM matches ORDER BY created_at, id");
  return rows.map(toMatch);
}

export async function setMatchStatus(id: string, status: MatchRow["status"]): Promise<void> {
  await getPool().query("UPDATE matches SET status = $2 WHERE id = $1", [id, status]);
}

// Every ball AFTER `since`, in order. This is what a reconnecting phone asks for.
export async function ballsSince(matchId: string, since: number, limit = 5000): Promise<Ball[]> {
  const { rows } = await getPool().query<BallDbRow>(
    "SELECT * FROM balls WHERE match_id = $1 AND seq > $2 ORDER BY seq LIMIT $3",
    [matchId, since, limit],
  );
  return rows.map(toBall);
}

// The balls of the innings being played and the one before it: enough to build the scoreboard.
export async function recentBalls(matchId: string): Promise<Ball[]> {
  const { rows } = await getPool().query<BallDbRow>(
    `SELECT * FROM balls
     WHERE match_id = $1
       AND innings >= (SELECT COALESCE(MAX(innings), 1) - 1 FROM balls WHERE match_id = $1)
     ORDER BY seq`,
    [matchId],
  );
  return rows.map(toBall);
}

// SQL for the first innings of the game being played (innings 1-2 are game 1, 3-4 game 2, ...), worked
// out from the latest stored ball; 1 before any ball. `param` is the placeholder holding the match id.
// The leaderboard and the chat only show this game, so every new game starts fresh.
export function currentGameFirstInningsSql(param: string): string {
  return `COALESCE((SELECT CASE WHEN MAX(innings) % 2 = 1 THEN MAX(innings) ELSE MAX(innings) - 1 END
                    FROM balls WHERE match_id = ${param}), 1)`;
}

// A looping match (the demo) plays game after game forever: innings 1-2 are game 1, 3-4 game 2, and so on.
// Only the game being played and the one before it are kept; older games are deleted. This keeps the
// database from growing forever, and keeps a fan who connects with since=0 from being sent hours of
// old balls. Sequence numbers are untouched: they keep counting up, so `since` works exactly as before.
// Returns how many balls were removed.
// The predictions and chat of those old games go with them.
export async function trimOldGames(matchId: string): Promise<number> {
  const pool = getPool();
  const { rows } = await pool.query<{ keep: number }>(`SELECT ${currentGameFirstInningsSql("$1")} - 2 AS keep`, [matchId]);
  const keepFrom = rows[0]?.keep ?? -1; // innings below this belong to games no longer needed
  if (keepFrom <= 1) return 0; // still in the first two games
  const { rowCount } = await pool.query("DELETE FROM balls WHERE match_id = $1 AND innings < $2", [matchId, keepFrom]);
  await pool.query("DELETE FROM predictions WHERE match_id = $1 AND innings < $2", [matchId, keepFrom]);
  // messages from before this rule existed have no innings: they are older still, so they go too
  await pool.query("DELETE FROM chat_messages WHERE match_id = $1 AND (innings IS NULL OR innings < $2)", [
    matchId,
    keepFrom,
  ]);
  return rowCount ?? 0;
}

export async function lastSeq(matchId: string): Promise<number> {
  const { rows } = await getPool().query<{ seq: number | null }>(
    "SELECT MAX(seq) AS seq FROM balls WHERE match_id = $1",
    [matchId],
  );
  return rows[0]?.seq ?? 0;
}

// Saves a ball with the next sequence number. The (match, seq) pair is unique in the database,
// so if two writers race, one of them is refused instead of creating a duplicate or a gap.
// Returns null when that happens.
export async function insertBall(
  matchId: string,
  b: Omit<Ball, "seq" | "commentary"> & { commentary?: string | null },
): Promise<Ball | null> {
  try {
    const { rows } = await getPool().query<BallDbRow>(
      `INSERT INTO balls (match_id, seq, innings, over, ball_in_over, batsman, bowler, runs,
                          extra_type, extra_runs, is_legal, is_wicket, wicket_kind, commentary)
       SELECT $1, COALESCE(MAX(seq), 0) + 1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13
       FROM balls WHERE match_id = $1
       RETURNING *`,
      [matchId, b.innings, b.over, b.ballInOver, b.batsman, b.bowler, b.runs, b.extraType, b.extraRuns, b.isLegal, b.isWicket, b.wicketKind, b.commentary ?? null],
    );
    return toBall(rows[0]);
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return null;
    throw err;
  }
}
