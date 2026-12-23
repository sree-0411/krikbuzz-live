import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db/pool";
import { ballsSince, recentBalls, trimOldGames } from "@/server/matches/repo";
import { bowlNextBall } from "@/server/simulator/service";
import { seededRng } from "@/server/simulator/generate";
import { createMatch, resetMatches } from "./helpers";

// The demo match plays game after game forever (innings 1-2 are game 1, 3-4 game 2, ...).
// Only the current game and the one before it are kept, so the history cannot grow forever.

beforeEach(async () => {
  await resetMatches();
});
afterAll(async () => {
  await getPool().end();
});

// Stores `count` balls for one innings, continuing the sequence numbers. With `allOut`, every
// ball is a wicket, so 10 balls finish the innings.
async function storeInnings(matchId: string, innings: number, count: number, allOut = false) {
  await getPool().query(
    `INSERT INTO balls (match_id, seq, innings, over, ball_in_over, batsman, bowler, runs,
                        extra_type, extra_runs, is_legal, is_wicket, wicket_kind)
     SELECT $1, COALESCE((SELECT MAX(seq) FROM balls WHERE match_id = $1), 0) + n, $2,
            (n - 1) / 6, ((n - 1) % 6) + 1, 'Batter', 'Bowler', 0, NULL, 0, true, $4, CASE WHEN $4 THEN 'bowled' END
     FROM generate_series(1, $3) AS n`,
    [matchId, innings, count, allOut],
  );
}

async function inningsStored(matchId: string): Promise<number[]> {
  const { rows } = await getPool().query<{ innings: number }>(
    "SELECT DISTINCT innings FROM balls WHERE match_id = $1 ORDER BY innings",
    [matchId],
  );
  return rows.map((r) => r.innings);
}

describe("old games of the demo match are cleared away", () => {
  it("keeps the game being played and the one before it", async () => {
    await createMatch("demo", { looping: true });
    for (let i = 1; i <= 6; i++) await storeInnings("demo", i, 5);
    expect(await trimOldGames("demo")).toBe(10); // innings 1 and 2
    expect(await inningsStored("demo")).toEqual([3, 4, 5, 6]);
  });

  it("keeps the whole previous game while a new game's first innings is on", async () => {
    await createMatch("demo", { looping: true });
    for (let i = 1; i <= 5; i++) await storeInnings("demo", i, 5);
    await trimOldGames("demo");
    expect(await inningsStored("demo")).toEqual([3, 4, 5]);
  });

  it("removes nothing during the first two games, or when there are no balls", async () => {
    await createMatch("demo", { looping: true });
    expect(await trimOldGames("demo")).toBe(0);
    for (let i = 1; i <= 4; i++) await storeInnings("demo", i, 5);
    expect(await trimOldGames("demo")).toBe(0);
    expect(await inningsStored("demo")).toEqual([1, 2, 3, 4]);
  });

  it("leaves the sequence numbers alone: since= keeps working and new balls carry on counting", async () => {
    await createMatch("demo", { looping: true });
    for (let i = 1; i <= 5; i++) await storeInnings("demo", i, 5); // seq 1..25
    await trimOldGames("demo");
    const all = await ballsSince("demo", 0);
    expect(all.map((b) => b.seq)).toEqual(Array.from({ length: 15 }, (_, i) => 11 + i)); // 11..25, in order
    expect((await ballsSince("demo", 20)).map((b) => b.seq)).toEqual([21, 22, 23, 24, 25]);
    const next = await bowlNextBall("demo", seededRng(1));
    expect(next?.seq).toBe(26);
  });

  it("happens by itself when the simulator starts a new game", async () => {
    await createMatch("demo", { looping: true });
    for (let i = 1; i <= 4; i++) await storeInnings("demo", i, 10, true); // four innings, each all out
    const ball = await bowlNextBall("demo", seededRng(3));
    expect(ball?.innings).toBe(5); // game 3 begins
    expect(await inningsStored("demo")).toEqual([3, 4, 5]);
    // the scoreboard still has what it needs: this innings and the one before
    expect(new Set((await recentBalls("demo")).map((b) => b.innings))).toEqual(new Set([4, 5]));
  });

  it("never touches a normal match", async () => {
    await createMatch("final", { looping: false });
    await storeInnings("final", 1, 10, true);
    const ball = await bowlNextBall("final", seededRng(2));
    expect(ball?.innings).toBe(2);
    expect(await inningsStored("final")).toEqual([1, 2]);
  });
});
