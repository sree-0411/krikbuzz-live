import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db/pool";
import { GET as listMatches } from "@/app/api/matches/route";
import { GET as matchSnapshot } from "@/app/api/matches/[id]/route";
import { GET as getBalls } from "@/app/api/matches/[id]/balls/route";
import { POST as simulate } from "@/app/api/matches/[id]/simulate/route";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as login } from "@/app/api/auth/login/route";
import { bowlNextBall } from "@/server/simulator/service";
import { seededRng } from "@/server/simulator/generate";
import { computeScoreboard } from "@/lib/cricket/scoreboard";
import type { Ball } from "@/lib/cricket/types";
import { ctx, createMatch, get, post, resetMatches, resetUsers } from "./helpers";

async function adminToken() {
  await signup(post("/api/auth/signup", { email: "admin@example.com", password: "password123", name: "Admin" }));
  await getPool().query("UPDATE users SET role = 'admin' WHERE email = 'admin@example.com'");
  const res = await login(post("/api/auth/login", { email: "admin@example.com", password: "password123" }));
  return (await res.json()).token as string;
}

async function fanToken() {
  const res = await signup(post("/api/auth/signup", { email: "fan@example.com", password: "password123", name: "Fan" }));
  return (await res.json()).token as string;
}

const balls = async (id: string, query = "") => {
  const res = await getBalls(get(`/api/matches/${id}/balls${query}`), ctx(id));
  return { res, body: await res.json() };
};

beforeEach(async () => {
  await resetMatches();
  await resetUsers();
  await createMatch("demo", { looping: true });
});
afterAll(async () => {
  await getPool().end();
});

describe("GET /api/matches", () => {
  it("lists the matches with a live score", async () => {
    const res = await listMatches();
    const { matches } = await res.json();
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ id: "demo", teamA: "India", teamB: "Australia", status: "live" });
    expect(matches[0].score).toMatchObject({ runs: 0, wickets: 0, overs: "0.0" });
  });
});

describe("balls and sequence numbers", () => {
  it("every ball gets the next number: 1, 2, 3 with no gaps", async () => {
    const rng = seededRng(1);
    for (let i = 0; i < 25; i++) await bowlNextBall("demo", rng);
    const { body } = await balls("demo");
    expect(body.balls.map((b: { seq: number }) => b.seq)).toEqual(Array.from({ length: 25 }, (_, i) => i + 1));
    expect(body.balls.every((b: { type: string }) => b.type === "ball")).toBe(true);
  });

  it("?since=N returns exactly the balls after N, in order (what a reconnecting phone needs)", async () => {
    const rng = seededRng(2);
    for (let i = 0; i < 12; i++) await bowlNextBall("demo", rng);

    expect((await balls("demo", "?since=0")).body.balls).toHaveLength(12);
    const after7 = (await balls("demo", "?since=7")).body.balls;
    expect(after7.map((b: { seq: number }) => b.seq)).toEqual([8, 9, 10, 11, 12]);
    expect((await balls("demo", "?since=12")).body.balls).toEqual([]);
    expect((await balls("demo", "?since=999")).body.balls).toEqual([]);
    expect((await balls("demo")).body.balls).toHaveLength(12); // no since = everything
  });

  it("rejects a bad since and an unknown match", async () => {
    expect((await balls("demo", "?since=abc")).res.status).toBe(400);
    expect((await balls("demo", "?since=-1")).res.status).toBe(400);
    expect((await balls("demo", "?since=1.5")).res.status).toBe(400);
    expect((await balls("nope")).res.status).toBe(404);
  });

  it("several writers at the same moment never create duplicate or missing numbers", async () => {
    await Promise.all(Array.from({ length: 8 }, () => bowlNextBall("demo", seededRng(3))));
    const seqs = (await balls("demo")).body.balls.map((b: { seq: number }) => b.seq);
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(seqs).toEqual(Array.from({ length: seqs.length }, (_, i) => i + 1));
    expect(seqs.length).toBeGreaterThan(0);
  });
});

describe("match snapshot", () => {
  it("the scoreboard is correct to the ball", async () => {
    const rng = seededRng(4);
    for (let i = 0; i < 40; i++) await bowlNextBall("demo", rng);

    const res = await matchSnapshot(get("/api/matches/demo"), ctx("demo"));
    const snap = await res.json();
    expect(snap.lastSeq).toBe(40);

    // check against our own plain counting of the balls the API returned
    const b = snap.balls as Ball[];
    const inn = b.filter((x) => x.innings === snap.scoreboard.innings);
    expect(snap.scoreboard.runs).toBe(inn.reduce((s, x) => s + x.runs + x.extraRuns, 0));
    expect(snap.scoreboard.wickets).toBe(inn.filter((x) => x.isWicket).length);
    const legal = inn.filter((x) => x.isLegal).length;
    expect(snap.scoreboard.overs).toBe(`${Math.floor(legal / 6)}.${legal % 6}`);
    expect(snap.scoreboard.runRate).toBe(Math.round(((snap.scoreboard.runs * 6) / legal) * 100) / 100);
    expect(snap.scoreboard).toEqual(computeScoreboard({ id: "demo", teamA: "India", teamB: "Australia", oversLimit: 20 }, b));
  });

  it("unknown match is a 404", async () => {
    expect((await matchSnapshot(get("/api/matches/nope"), ctx("nope"))).status).toBe(404);
  });
});

describe("POST /api/matches/:id/simulate is admin only", () => {
  it("401 without a token, 403 for a fan", async () => {
    const anon = await simulate(post("/api/matches/demo/simulate", {}), ctx("demo"));
    expect(anon.status).toBe(401);
    const fan = await simulate(post("/api/matches/demo/simulate", {}, await fanToken()), ctx("demo"));
    expect(fan.status).toBe(403);
    expect((await balls("demo")).body.balls).toHaveLength(0); // nothing was bowled
  });

  it("an admin can bowl balls, with a sensible limit", async () => {
    const token = await adminToken();
    const one = await simulate(post("/api/matches/demo/simulate", {}, token), ctx("demo"));
    expect((await one.json()).balls).toHaveLength(1);
    const six = await simulate(post("/api/matches/demo/simulate", { balls: 6 }, token), ctx("demo"));
    expect((await six.json()).balls.map((b: { seq: number }) => b.seq)).toEqual([2, 3, 4, 5, 6, 7]);
    const tooMany = await simulate(post("/api/matches/demo/simulate", { balls: 5000 }, token), ctx("demo"));
    expect(tooMany.status).toBe(400);
    const nope = await simulate(post("/api/matches/nope/simulate", {}, token), ctx("nope"));
    expect(nope.status).toBe(404);
  });
});

describe("a normal match finishes, the demo match never does", () => {
  it("a 1-over match completes after two innings and then bowls nothing more", async () => {
    await createMatch("short", { oversLimit: 1 });
    const rng = seededRng(5);
    let bowled = 0;
    while ((await bowlNextBall("short", rng)) && bowled < 200) bowled++;
    expect(bowled).toBeLessThan(200);

    const { rows } = await getPool().query("SELECT status FROM matches WHERE id = 'short'");
    expect(rows[0].status).toBe("completed");
    const all = (await balls("short")).body.balls as { innings: number }[];
    expect(Math.max(...all.map((b) => b.innings))).toBe(2);
    expect(await bowlNextBall("short", rng)).toBeNull();
  });

  it("the demo match carries on into a new game", async () => {
    await getPool().query("UPDATE matches SET overs_limit = 1 WHERE id = 'demo'");
    const rng = seededRng(6);
    for (let i = 0; i < 60; i++) await bowlNextBall("demo", rng);
    const all = (await balls("demo")).body.balls as { innings: number }[];
    expect(Math.max(...all.map((b) => b.innings))).toBeGreaterThan(2);
  });
});
