import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db/pool";
import { POST as predict, GET as myPredictions } from "@/app/api/matches/[id]/predictions/route";
import { GET as getLeaderboard } from "@/app/api/matches/[id]/leaderboard/route";
import { insertBall, getMatch } from "@/server/matches/repo";
import { insertPrediction, leaderboard, scoreOver } from "@/server/predictions/repo";
import { afterBallSaved } from "@/server/predictions/service";
import { bowlNextBall } from "@/server/simulator/service";
import { seededRng } from "@/server/simulator/generate";
import { nextInningsState } from "@/lib/cricket/state";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import { bucketFor, nextOpenOver, pointsFor, whyOverIsClosed } from "@/lib/predictions";
import { createMatch, ctx, get, makeFan, post, resetMatches, resetUsers } from "./helpers";

beforeEach(async () => {
  await resetMatches();
  await resetUsers();
  await createMatch("demo", { looping: true });
});
afterAll(async () => {
  await getPool().end();
});

// ---------- the rules, with no database ----------

const MATCH: MatchInfo = { id: "t", teamA: "India", teamB: "Australia", oversLimit: 2 };

function ball(seq: number, over: number, ballInOver: number, runs = 0, innings = 1): Ball {
  return {
    seq, innings, over, ballInOver, batsman: "A", bowler: "B", runs, extraType: null, extraRuns: 0,
    isLegal: true, isWicket: false, wicketKind: null, commentary: null,
  };
}
const overOf = (n: number, startSeq: number, over: number, runsEach = 0) =>
  Array.from({ length: n }, (_, i) => ball(startSeq + i, over, i + 1, runsEach));

describe("buckets and points", () => {
  it("puts runs into the right bucket at every edge", () => {
    expect([0, 5, 6, 10, 11, 36].map(bucketFor)).toEqual(["0-5", "0-5", "6-10", "6-10", "11+", "11+"]);
  });

  it("gives 10 for the right bucket, 3 for a neighbour and 0 for the far one", () => {
    expect(pointsFor("6-10", "6-10")).toBe(10);
    expect(pointsFor("0-5", "6-10")).toBe(3);
    expect(pointsFor("11+", "6-10")).toBe(3);
    expect(pointsFor("6-10", "0-5")).toBe(3);
    expect(pointsFor("0-5", "11+")).toBe(0);
    expect(pointsFor("11+", "0-5")).toBe(0);
  });
});

describe("which over can be guessed", () => {
  it("is the very first over before any ball", () => {
    expect(nextOpenOver(MATCH, [])).toEqual({ innings: 1, over: 0 });
    expect(whyOverIsClosed(MATCH, [], { innings: 1, over: 0 })).toBeNull();
    expect(whyOverIsClosed(MATCH, [], { innings: 2, over: 0 })).toMatch(/not started/);
  });

  it("is the over after the one being bowled", () => {
    const balls = overOf(3, 1, 0); // over 0 in progress
    expect(nextOpenOver(MATCH, balls)).toEqual({ innings: 1, over: 1 });
    expect(whyOverIsClosed(MATCH, balls, { innings: 1, over: 0 })).toMatch(/already started/);
    expect(whyOverIsClosed(MATCH, balls, { innings: 1, over: 1 })).toBeNull();
  });

  it("is still the next one when an over has just finished", () => {
    expect(nextOpenOver({ ...MATCH, oversLimit: 5 }, overOf(6, 1, 0))).toEqual({ innings: 1, over: 1 });
  });

  it("is nothing during the last over of an innings", () => {
    expect(nextOpenOver(MATCH, [...overOf(6, 1, 0), ...overOf(2, 7, 1)])).toBeNull();
  });

  it("is the first over of the next innings once this one is finished", () => {
    const finished = [...overOf(6, 1, 0), ...overOf(6, 7, 1)]; // 2 overs = a full innings
    expect(nextOpenOver(MATCH, finished)).toEqual({ innings: 2, over: 0 });
    expect(whyOverIsClosed(MATCH, finished, { innings: 2, over: 0 })).toBeNull();
    expect(whyOverIsClosed(MATCH, finished, { innings: 1, over: 1 })).toMatch(/finished/);
  });

  it("rejects an over outside the match", () => {
    expect(whyOverIsClosed(MATCH, [], { innings: 1, over: 2 })).toMatch(/^over must be/);
    expect(whyOverIsClosed(MATCH, [], { innings: 1, over: -1 })).toMatch(/^over must be/);
  });
});

// ---------- the API ----------

const place = (token: string | undefined, body: unknown, id = "demo") =>
  predict(post(`/api/matches/${id}/predictions`, body, token), ctx(id));

async function bowl(n: number, rng = seededRng(7)) {
  for (let i = 0; i < n; i++) await bowlNextBall("demo", rng);
}

describe("POST /api/matches/:id/predictions", () => {
  it("needs a login", async () => {
    expect((await place(undefined, { innings: 1, over: 0, bucket: "0-5" })).status).toBe(401);
  });

  it("answers 404 for an unknown match", async () => {
    const fan = await makeFan("Asha");
    expect((await place(fan.token, { innings: 1, over: 0, bucket: "0-5" }, "nope")).status).toBe(404);
  });

  it("refuses badly formed guesses with 400", async () => {
    const fan = await makeFan("Asha");
    for (const body of [
      { innings: 1, over: 0, bucket: "12-20" },
      { innings: 1, over: 0 },
      { innings: 0, over: 0, bucket: "0-5" },
      { innings: "1", over: 0, bucket: "0-5" },
      { innings: 1, over: -1, bucket: "0-5" },
      { innings: 1, over: 1.5, bucket: "0-5" },
      { innings: 1, over: 20, bucket: "0-5" }, // a 20-over match only has overs 0 to 19
    ]) {
      expect((await place(fan.token, body)).status, JSON.stringify(body)).toBe(400);
    }
  });

  it("accepts a guess for an over that has not started", async () => {
    const fan = await makeFan("Asha");
    await bowl(3); // over 0 is being bowled
    const res = await place(fan.token, { innings: 1, over: 1, bucket: "6-10" });
    expect(res.status).toBe(201);
    expect((await res.json()).prediction).toMatchObject({ innings: 1, over: 1, bucket: "6-10", points: null });
  });

  it("locks an over as soon as its first ball is bowled", async () => {
    const early = await makeFan("Early");
    const late = await makeFan("Late");
    expect((await place(early.token, { innings: 1, over: 0, bucket: "0-5" })).status).toBe(201); // before any ball
    await bowl(1);
    const res = await place(late.token, { innings: 1, over: 0, bucket: "0-5" });
    expect(res.status).toBe(409);
    expect((await res.json()).error).toMatch(/already started/);
  });

  it("allows only one guess per fan per over, but different overs are fine", async () => {
    const fan = await makeFan("Asha");
    const other = await makeFan("Ravi");
    expect((await place(fan.token, { innings: 1, over: 0, bucket: "0-5" })).status).toBe(201);
    const again = await place(fan.token, { innings: 1, over: 0, bucket: "11+" });
    expect(again.status).toBe(409);
    expect((await again.json()).error).toMatch(/already predicted/);
    expect((await place(fan.token, { innings: 1, over: 1, bucket: "11+" })).status).toBe(201);
    expect((await place(other.token, { innings: 1, over: 0, bucket: "11+" })).status).toBe(201);
    // the first guess was not overwritten
    const { predictions } = await (await myPredictions(get("/api/matches/demo/predictions", fan.token), ctx("demo"))).json();
    expect(predictions.find((p: { over: number }) => p.over === 0).bucket).toBe("0-5");
  });

  it("is closed when the match is not live", async () => {
    const fan = await makeFan("Asha");
    await getPool().query("UPDATE matches SET status = 'completed' WHERE id = 'demo'");
    expect((await place(fan.token, { innings: 1, over: 0, bucket: "0-5" })).status).toBe(409);
  });

  it("lists only my own guesses", async () => {
    const a = await makeFan("Asha");
    const b = await makeFan("Ravi");
    await place(a.token, { innings: 1, over: 0, bucket: "0-5" });
    await place(b.token, { innings: 1, over: 0, bucket: "11+" });
    const res = await myPredictions(get("/api/matches/demo/predictions", a.token), ctx("demo"));
    const { predictions } = await res.json();
    expect(predictions).toHaveLength(1);
    expect(predictions[0].bucket).toBe("0-5");
    expect((await myPredictions(get("/api/matches/demo/predictions"), ctx("demo"))).status).toBe(401);
  });
});

// ---------- scoring ----------

// Bowls a hand-made legal ball with known runs (no randomness).
async function legalBall(over: number, ballInOver: number, runs: number, extra: Partial<Ball> = {}, innings = 1) {
  const saved = await insertBall("demo", {
    innings, over, ballInOver, batsman: "A", bowler: "B", runs, extraType: null, extraRuns: 0,
    isLegal: true, isWicket: false, wicketKind: null, ...extra,
  });
  if (!saved) throw new Error("ball was not saved");
  return saved;
}

async function guess(name: string, over: number, bucket: "0-5" | "6-10" | "11+") {
  const fan = await makeFan(name);
  const res = await insertPrediction(fan.id, "demo", 1, over, bucket);
  expect(res.ok).toBe(true);
  return fan;
}

const pointsOf = async (userId: string, over = 0) =>
  (await getPool().query("SELECT points FROM predictions WHERE user_id = $1 AND over = $2", [userId, over])).rows[0].points;

describe("scoring an over", () => {
  it("gives 10 / 3 / 0 points for exact / neighbouring / far buckets", async () => {
    const exact = await guess("Exact", 0, "11+");
    const near = await guess("Near", 0, "6-10");
    const far = await guess("Far", 0, "0-5");
    for (const [i, runs] of [4, 4, 1, 0, 2, 1].entries()) await legalBall(0, i + 1, runs); // 12 runs: "11+"

    expect(await scoreOver("demo", 1, 0)).toBe(3);
    expect(await pointsOf(exact.id)).toBe(10);
    expect(await pointsOf(near.id)).toBe(3);
    expect(await pointsOf(far.id)).toBe(0);
  });

  it("counts extras in the over's runs, and a wide does not use up a ball", async () => {
    const six = await guess("Six", 0, "6-10");
    // 6 legal balls scoring 2+0+1+0+2+1 = 6 runs off the bat, plus a wide worth 1: 7 runs in the over
    await legalBall(0, 1, 2);
    await legalBall(0, 1, 0, { isLegal: false, extraType: "wide", extraRuns: 1 }); // not a legal ball
    for (const [i, runs] of [0, 1, 0, 2, 1].entries()) await legalBall(0, i + 2, runs);
    await scoreOver("demo", 1, 0);
    expect(await pointsOf(six.id)).toBe(10);
  });

  it("scores a guess only once", async () => {
    const fan = await guess("Asha", 0, "0-5");
    for (let i = 1; i <= 6; i++) await legalBall(0, i, 0);
    expect(await scoreOver("demo", 1, 0)).toBe(1);
    expect(await scoreOver("demo", 1, 0)).toBe(0);
    expect(await pointsOf(fan.id)).toBe(10);
  });

  it("scores through the match loop when the 6th legal ball is bowled", async () => {
    const fan = await makeFan("Asha");
    await insertPrediction(fan.id, "demo", 1, 0, "0-5");
    const rng = seededRng(11);
    let last: Ball | null = null;
    for (let i = 0; i < 40; i++) {
      last = await bowlNextBall("demo", rng);
      if (last?.isLegal && last.ballInOver === 6) break;
      // the guess stays pending until the over is over
      expect(await pointsOf(fan.id)).toBeNull();
    }
    expect(last?.ballInOver).toBe(6);
    const { rows } = await getPool().query("SELECT COALESCE(SUM(runs + extra_runs), 0)::int AS t FROM balls WHERE innings = 1 AND over = 0");
    expect(await pointsOf(fan.id)).toBe(pointsFor("0-5", bucketFor(rows[0].t)));
  });

  it("closes guesses for overs that can never be bowled when an innings ends early", async () => {
    // overs 0 and 1 are played; the innings then ends in over 1 (the 10th wicket)
    await legalBall(0, 1, 0);
    for (let i = 2; i <= 6; i++) await legalBall(0, i, 0);
    const played = await guess("Played", 1, "0-5"); // over 1 has not started yet
    const never = await guess("Never", 5, "11+"); // over 5 will never be bowled
    for (let i = 1; i <= 3; i++) await legalBall(1, i, 0, { isWicket: true, wicketKind: "bowled" });
    // the 10th wicket needs 9 before it: add 6 earlier wickets to the first over's balls
    await getPool().query("UPDATE balls SET is_wicket = true WHERE match_id = 'demo' AND over = 0 AND ball_in_over <= 6");
    // now 6 + 3 = 9 wickets are stored; the next ball is the 10th
    const match = (await getMatch("demo"))!;
    const { rows } = await getPool().query("SELECT * FROM balls WHERE match_id = 'demo' ORDER BY seq");
    const stored = rows.map((r) => ({
      seq: r.seq, innings: r.innings, over: r.over, ballInOver: r.ball_in_over, batsman: r.batsman, bowler: r.bowler,
      runs: r.runs, extraType: r.extra_type, extraRuns: r.extra_runs, isLegal: r.is_legal, isWicket: r.is_wicket,
      wicketKind: r.wicket_kind, commentary: r.commentary,
    })) as Ball[];
    const before = nextInningsState(match, stored);
    expect(before.wickets).toBe(9);
    const tenth = await legalBall(1, 4, 0, { isWicket: true, wicketKind: "bowled" });
    await afterBallSaved(match, before, tenth);

    expect(await pointsOf(played.id, 1)).toBe(10); // over 1 had 0 runs: "0-5"
    expect(await pointsOf(never.id, 5)).toBe(0); // closed, not left pending forever
  });

  it("cannot be guessed after the first ball even by a race: the insert itself refuses", async () => {
    const fan = await makeFan("Asha");
    await legalBall(0, 1, 0);
    expect(await insertPrediction(fan.id, "demo", 1, 0, "0-5")).toEqual({ ok: false, reason: "locked" });
  });
});

// ---------- leaderboard ----------

describe("leaderboard", () => {
  async function setPoints(userId: string, over: number, points: number) {
    await getPool().query(
      "INSERT INTO predictions (user_id, match_id, innings, over, bucket, points) VALUES ($1, 'demo', 1, $2, '0-5', $3)",
      [userId, over, points],
    );
  }

  it("ranks fans by total points, with shared ranks for ties", async () => {
    const a = await makeFan("Asha");
    const b = await makeFan("Ravi");
    const c = await makeFan("Meena");
    const d = await makeFan("Zed");
    await setPoints(a.id, 0, 10);
    await setPoints(a.id, 1, 10); // 20
    await setPoints(b.id, 0, 13); // 13
    await setPoints(c.id, 0, 10);
    await setPoints(c.id, 1, 3); // 13
    await getPool().query("INSERT INTO predictions (user_id, match_id, innings, over, bucket) VALUES ($1, 'demo', 1, 0, '0-5')", [d.id]); // still waiting: 0

    const res = await getLeaderboard(get("/api/matches/demo/leaderboard"), ctx("demo"));
    expect(res.status).toBe(200);
    const { leaderboard: rows } = await res.json();
    expect(rows.map((r: { name: string; rank: number; points: number }) => [r.name, r.rank, r.points])).toEqual([
      ["Asha", 1, 20],
      ["Meena", 2, 13], // same points as Ravi: same rank
      ["Ravi", 2, 13],
      ["Zed", 4, 0],
    ]);
    expect(rows[3]).toMatchObject({ scored: 0, predictions: 1 });
    expect(JSON.stringify(rows)).not.toContain("@"); // no email addresses
  });

  it("is empty when nobody has played, needs no login, and checks its input", async () => {
    const res = await getLeaderboard(get("/api/matches/demo/leaderboard"), ctx("demo"));
    expect((await res.json()).leaderboard).toEqual([]);
    expect((await getLeaderboard(get("/api/matches/demo/leaderboard?limit=0"), ctx("demo"))).status).toBe(400);
    expect((await getLeaderboard(get("/api/matches/nope/leaderboard"), ctx("nope"))).status).toBe(404);
  });

  it("only counts this match", async () => {
    await createMatch("other");
    const a = await makeFan("Asha");
    await getPool().query(
      "INSERT INTO predictions (user_id, match_id, innings, over, bucket, points) VALUES ($1, 'other', 1, 0, '0-5', 10)",
      [a.id],
    );
    expect(await leaderboard("demo")).toEqual([]);
    expect(await leaderboard("other")).toHaveLength(1);
  });
});
