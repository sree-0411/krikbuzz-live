import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db/pool";
import { ballsSince, recentBalls, trimOldGames } from "@/server/matches/repo";
import { bowlNextBall } from "@/server/simulator/service";
import { seededRng } from "@/server/simulator/generate";
import { leaderboard } from "@/server/predictions/repo";
import { insertMessage, recentMessages } from "@/server/chat/repo";
import { createMatch, resetMatches, resetUsers } from "./helpers";

// The demo match plays game after game forever (innings 1-2 are game 1, 3-4 game 2, ...).
// Only the current game and the one before it are kept, so the history cannot grow forever.

beforeEach(async () => {
  await resetMatches();
  await resetUsers();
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

describe("each new game starts a fresh leaderboard and chat", () => {
  async function fan(name: string): Promise<string> {
    const { rows } = await getPool().query<{ id: string }>(
      "INSERT INTO users (email, name, password_hash) VALUES ($1, $2, 'x') RETURNING id",
      [`${name.toLowerCase()}-game@example.com`, name],
    );
    return rows[0].id;
  }
  async function guess(userId: string, innings: number, points: number) {
    await getPool().query(
      "INSERT INTO predictions (user_id, match_id, innings, over, bucket, points) VALUES ($1, 'demo', $2, 0, '0-5', $3)",
      [userId, innings, points],
    );
  }

  it("the leaderboard only counts the game being played", async () => {
    await createMatch("demo", { looping: true });
    const asha = await fan("Asha");
    const ravi = await fan("Ravi");
    await storeInnings("demo", 1, 5);
    await guess(asha, 1, 10); // game 1
    expect((await leaderboard("demo")).map((e) => e.name)).toEqual(["Asha"]);

    await storeInnings("demo", 2, 5);
    await storeInnings("demo", 3, 5); // game 2 begins
    expect(await leaderboard("demo")).toEqual([]); // a fresh board
    await guess(ravi, 3, 3);
    expect((await leaderboard("demo")).map((e) => [e.name, e.points])).toEqual([["Ravi", 3]]);
  });

  it("the chat only shows messages from the game being played", async () => {
    await createMatch("demo", { looping: true });
    const asha = await fan("Asha");
    await storeInnings("demo", 1, 5);
    await insertMessage("demo", asha, "game one message");
    await storeInnings("demo", 2, 5);
    await insertMessage("demo", asha, "still game one");
    expect((await recentMessages("demo")).map((m) => m.text)).toEqual(["game one message", "still game one"]);

    await storeInnings("demo", 3, 5); // game 2 begins
    expect(await recentMessages("demo")).toEqual([]);
    await insertMessage("demo", asha, "game two message");
    expect((await recentMessages("demo")).map((m) => m.text)).toEqual(["game two message"]);
  });

  it("clearing old games also clears their predictions and chat", async () => {
    await createMatch("demo", { looping: true });
    const asha = await fan("Asha");
    for (let i = 1; i <= 5; i++) {
      await storeInnings("demo", i, 5);
      await guess(asha, i, 1);
      await insertMessage("demo", asha, `innings ${i}`);
    }
    await getPool().query("INSERT INTO chat_messages (match_id, user_id, text) VALUES ('demo', $1, 'from before games were tracked')", [asha]);
    await trimOldGames("demo");
    const kept = await getPool().query<{ innings: number }>("SELECT innings FROM predictions ORDER BY innings");
    expect(kept.rows.map((r) => r.innings)).toEqual([3, 4, 5]);
    const chat = await getPool().query<{ text: string }>("SELECT text FROM chat_messages ORDER BY id");
    expect(chat.rows.map((r) => r.text)).toEqual(["innings 3", "innings 4", "innings 5"]);
  });
});
