import { getPool } from "../db/pool";
import { currentGameFirstInningsSql } from "../matches/repo";
import { bucketFor, pointsFor, type Bucket } from "@/lib/predictions";
import type { LeaderboardEntry } from "@/lib/events";

export interface PredictionRow {
  innings: number;
  over: number;
  bucket: Bucket;
  points: number | null; // empty until the over has finished
  createdAt: string;
}

type Placed = { ok: true; prediction: PredictionRow } | { ok: false; reason: "locked" | "duplicate" };

// Saves a guess. ONE statement both checks "no ball of this over exists yet" and inserts,
// and the database's unique rule (user, match, innings, over) refuses a second guess.
export async function insertPrediction(
  userId: string,
  matchId: string,
  innings: number,
  over: number,
  bucket: Bucket,
): Promise<Placed> {
  try {
    const { rows } = await getPool().query(
      `INSERT INTO predictions (user_id, match_id, innings, over, bucket)
       SELECT $1, $2, $3, $4, $5
       WHERE NOT EXISTS (SELECT 1 FROM balls WHERE match_id = $2 AND innings = $3 AND over = $4)
       RETURNING innings, over, bucket, points, created_at`,
      [userId, matchId, innings, over, bucket],
    );
    if (rows.length === 0) return { ok: false, reason: "locked" };
    return { ok: true, prediction: toPrediction(rows[0]) };
  } catch (err) {
    if ((err as { code?: string }).code === "23505") return { ok: false, reason: "duplicate" };
    throw err;
  }
}

function toPrediction(r: { innings: number; over: number; bucket: Bucket; points: number | null; created_at: Date }): PredictionRow {
  return { innings: r.innings, over: r.over, bucket: r.bucket, points: r.points, createdAt: r.created_at.toISOString() };
}

// A fan's own guesses, newest first.
export async function predictionsOf(userId: string, matchId: string, limit = 50): Promise<PredictionRow[]> {
  const { rows } = await getPool().query(
    `SELECT innings, over, bucket, points, created_at FROM predictions
     WHERE user_id = $1 AND match_id = $2
     ORDER BY innings DESC, over DESC LIMIT $3`,
    [userId, matchId, limit],
  );
  return rows.map(toPrediction);
}

// Scores every waiting guess for one finished over. Safe to run twice: only guesses that
// have no points yet are touched. Returns how many fans were scored.
export async function scoreOver(matchId: string, innings: number, over: number): Promise<number> {
  const pool = getPool();
  const { rows: waiting } = await pool.query<{ id: string; bucket: Bucket }>(
    "SELECT id, bucket FROM predictions WHERE match_id = $1 AND innings = $2 AND over = $3 AND points IS NULL",
    [matchId, innings, over],
  );
  if (waiting.length === 0) return 0;

  // runs in the over = runs off the bat + all extras
  const { rows } = await pool.query<{ total: number }>(
    "SELECT COALESCE(SUM(runs + extra_runs), 0)::int AS total FROM balls WHERE match_id = $1 AND innings = $2 AND over = $3",
    [matchId, innings, over],
  );
  const actual = bucketFor(rows[0].total);

  const res = await pool.query(
    `UPDATE predictions p SET points = v.points
     FROM unnest($1::bigint[], $2::int[]) AS v(id, points)
     WHERE p.id = v.id AND p.points IS NULL`,
    [waiting.map((w) => w.id), waiting.map((w) => pointsFor(w.bucket, actual))],
  );
  return res.rowCount ?? 0;
}

// When an innings ends early (everyone out, or the target was reached) the overs that were never
// bowled can no longer be scored. Those guesses are closed with 0 points so nothing stays pending.
export async function closeUnplayedGuesses(matchId: string, innings: number): Promise<number> {
  const res = await getPool().query(
    "UPDATE predictions SET points = 0 WHERE match_id = $1 AND innings = $2 AND points IS NULL",
    [matchId, innings],
  );
  return res.rowCount ?? 0;
}

// Fans ranked by total points in the game being played (the demo match starts a fresh board every
// new game). Fans with the same points share a rank (1, 2, 2, 4).
export async function leaderboard(matchId: string, limit = 50): Promise<LeaderboardEntry[]> {
  const { rows } = await getPool().query<{ user_id: string; name: string; points: number; scored: number; predictions: number }>(
    `SELECT u.id AS user_id, u.name,
            COALESCE(SUM(p.points), 0)::int AS points,
            COUNT(p.points)::int AS scored,
            COUNT(*)::int AS predictions
     FROM predictions p JOIN users u ON u.id = p.user_id
     WHERE p.match_id = $1 AND p.innings >= ${currentGameFirstInningsSql("$1")}
     GROUP BY u.id, u.name
     ORDER BY points DESC, scored DESC, u.name, u.id
     LIMIT $2`,
    [matchId, limit],
  );
  let rank = 0;
  let previous: number | null = null;
  return rows.map((r, i) => {
    if (previous === null || r.points !== previous) rank = i + 1;
    previous = r.points;
    return { rank, userId: r.user_id, name: r.name, points: r.points, scored: r.scored, predictions: r.predictions };
  });
}
