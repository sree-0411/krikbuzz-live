import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/server/db/pool";
import { GET as getSummary } from "@/app/api/matches/[id]/summary/route";
import { insertBall } from "@/server/matches/repo";
import { numbersAreFromFacts } from "@/server/ai/summary";
import { resetLlmState } from "@/server/ai/llm";
import { inningsFacts, templateRecap } from "@/lib/cricket/summary";
import type { Ball } from "@/lib/cricket/types";
import { createMatch, ctx, get, resetMatches } from "./helpers";

const ENV = ["GEMINI_API_KEY", "GROQ_API_KEY"] as const;
const saved: Record<string, string | undefined> = {};
const A = "Aarav Sharma", R = "Rohan Verma", K = "Kabir Singh", L = "Lucas Murray";
const J = "Jack Carter", D = "Dev Kapoor";

beforeEach(async () => {
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  resetLlmState();
  (globalThis as { __krikbuzzSummaries?: unknown }).__krikbuzzSummaries = undefined;
  await resetMatches();
  await createMatch("demo", { looping: true, oversLimit: 1 }); // one-over innings keep the sums small
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
  resetLlmState();
});
afterAll(async () => {
  await getPool().end();
});

const MATCH = { id: "demo", teamA: "India", teamB: "Australia", oversLimit: 1 };

let seq = 0;
function ball(innings: number, n: number, batsman: string, bowler: string, o: Partial<Ball> = {}): Ball {
  return {
    seq: ++seq, innings, over: 0, ballInOver: n, batsman, bowler, runs: 0, extraType: null, extraRuns: 0, isLegal: true,
    isWicket: false, wicketKind: null, commentary: null, ...o,
  };
}

// India's innings: Aarav 4, 6, 1, Rohan caught off Lucas, Kabir 0, 2 -> 13/1 in 1.0 overs
const firstInnings = (): Ball[] => [
  ball(1, 1, A, L, { runs: 4 }), ball(1, 2, A, L, { runs: 6 }), ball(1, 3, A, L, { runs: 1 }),
  ball(1, 4, R, L, { isWicket: true, wicketKind: "caught" }), ball(1, 5, K, L, {}), ball(1, 6, K, L, { runs: 2 }),
];

describe("the three highlights", () => {
  it("are worked out from the balls: top batter, best bowler, costliest over", () => {
    const f = inningsFacts(MATCH, 1, firstInnings());
    expect(f).toMatchObject({ team: "India", runs: 13, wickets: 1, overs: "1.0", finished: true, result: null, target: null });
    expect(f.highlights).toEqual([
      "Aarav Sharma top-scored with 11 runs off 3 balls (1 four, 1 six).",
      "Lucas Murray was the pick of the bowlers with 1 wicket for 13 runs in 1.0 overs.",
      "Over 1 was the most expensive, going for 13 runs.",
    ]);
    expect(templateRecap(f)).toBe(`India finished on 13/1 in 1.0 overs. ${f.highlights.join(" ")}`);
  });

  it("report each way a chase can end", () => {
    const chase = (runs: number[]) => [...firstInnings(), ...runs.map((r, i) => ball(2, i + 1, J, D, { runs: r }))];

    // target 14: 4 + 4 + 6 gets there in 3 balls
    expect(inningsFacts(MATCH, 2, chase([4, 4, 6])).result).toBe("chased down the target of 14 with 10 wickets in hand");
    // 10 off 6 balls falls short
    const short = inningsFacts(MATCH, 2, chase([1, 4, 2, 1, 2, 0]));
    expect(short).toMatchObject({ team: "Australia", runs: 10, target: 14, finished: true });
    expect(short.result).toBe("fell short of the target of 14 by 3 runs");
    // 13 off 6 balls: level with the first innings
    expect(inningsFacts(MATCH, 2, chase([4, 4, 1, 2, 2, 0])).result).toMatch(/tied/);
  });

  it("is not finished while the innings is still being played", () => {
    expect(inningsFacts(MATCH, 1, firstInnings().slice(0, 3)).finished).toBe(false);
  });

  it("still gives something sensible for a dull innings with no boundaries or wickets", () => {
    const dull = [1, 2, 3, 4, 5, 6].map((n) => ball(1, n, A, L, { runs: n % 2 }));
    const f = inningsFacts(MATCH, 1, dull);
    expect(f.highlights).toHaveLength(3);
    expect(f.highlights[1]).toMatch(/most economical bowler, conceding 3 runs/); // nobody took a wicket, so the tightest bowler instead
    for (const h of f.highlights) expect(h).not.toMatch(/undefined|NaN|null/);
  });
});

describe("numbersAreFromFacts", () => {
  const facts = "India finished on 13/1 in 1.0 overs. Aarav Sharma top-scored with 11 runs off 3 balls.";
  it("accepts a paragraph that only uses the listed numbers", () => {
    expect(numbersAreFromFacts("India ended on 13/1 after 1.0 overs, with Aarav Sharma making 11 off 3.", facts)).toBe(true);
    expect(numbersAreFromFacts("A quiet innings with no numbers at all.", facts)).toBe(true);
  });
  it("rejects a paragraph with a number of its own", () => {
    expect(numbersAreFromFacts("India ended on 13/1, a score of 150 is rarely beaten.", facts)).toBe(false);
    expect(numbersAreFromFacts("Aarav Sharma made 12.", facts)).toBe(false);
  });
});

// ---------- the route ----------

async function save(balls: Ball[]) {
  for (const b of balls) {
    const { seq: _seq, commentary: _c, ...rest } = b;
    void _seq; void _c;
    await insertBall("demo", rest);
  }
}
const summary = async (query = "") => {
  const res = await getSummary(get(`/api/matches/demo/summary${query}`), ctx("demo"));
  return { status: res.status, body: await res.json() };
};
const gemini = (text: string) => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });

describe("GET /api/matches/:id/summary", () => {
  it("is 404 before any ball, and 404 for an innings that was never played", async () => {
    expect((await summary()).status).toBe(404);
    await save(firstInnings());
    expect((await summary("?innings=5")).status).toBe(404);
  });

  it("returns the latest finished innings with 3 highlights and a recap (no AI needed)", async () => {
    await save(firstInnings());
    const { status, body } = await summary();
    expect(status).toBe(200);
    expect(body.summary).toMatchObject({ innings: 1, team: "India", runs: 13, wickets: 1, overs: "1.0", source: "template" });
    expect(body.summary.highlights).toHaveLength(3);
    expect(body.summary.text).toContain("India finished on 13/1 in 1.0 overs.");
  });

  it("picks the previous innings while the current one is still being played", async () => {
    await save(firstInnings());
    await save([ball(2, 1, J, D, { runs: 1 })]);
    expect((await summary()).body.summary.innings).toBe(1);
    expect((await summary("?innings=2")).status).toBe(409);
  });

  it("rejects a bad innings number", async () => {
    expect((await summary("?innings=abc")).status).toBe(400);
    expect((await summary("?innings=0")).status).toBe(400);
    expect((await getSummary(get("/api/matches/nope/summary"), ctx("nope"))).status).toBe(404);
  });

  it("uses the AI's recap only when its numbers come from the facts, and asks just once per innings", async () => {
    await save(firstInnings());
    process.env.GEMINI_API_KEY = "g";
    const fetchMock = vi.fn(async () => gemini("India closed on 13/1 in 1.0 overs, led by Aarav Sharma's 11."));
    vi.stubGlobal("fetch", fetchMock);

    const first = await summary();
    expect(first.body.summary).toMatchObject({ source: "ai", text: "India closed on 13/1 in 1.0 overs, led by Aarav Sharma's 11." });
    expect(first.body.summary.highlights).toHaveLength(3); // the facts are still ours
    await summary();
    expect(fetchMock).toHaveBeenCalledTimes(1); // a finished innings never changes, so it is remembered
  });

  it("falls back to the plain recap when the AI invents a number", async () => {
    await save(firstInnings());
    process.env.GEMINI_API_KEY = "g";
    vi.stubGlobal("fetch", vi.fn(async () => gemini("India made 13/1, their best total of 187 against this attack.")));
    const { body } = await summary();
    expect(body.summary.source).toBe("template");
    expect(body.summary.text).not.toContain("187");
  });
});
