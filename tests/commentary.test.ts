import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/server/db/pool";
import { GET as getBalls } from "@/app/api/matches/[id]/balls/route";
import { insertBall } from "@/server/matches/repo";
import { bowlNextBall } from "@/server/simulator/service";
import { seededRng } from "@/server/simulator/generate";
import { acceptableLine, enrichCommentary, flushCommentary } from "@/server/ai/commentary";
import { askLlm, llmConfigured, resetLlmState } from "@/server/ai/llm";
import { setEventPublisher, setWatcherCounter } from "@/server/realtime/publish";
import { isNotable, templateCommentary } from "@/lib/commentary";
import type { Ball } from "@/lib/cricket/types";
import { createMatch, ctx, get, resetMatches } from "./helpers";

const KEYS = ["GEMINI_API_KEY", "GROQ_API_KEY", "GEMINI_MODEL", "GROQ_MODEL", "LLM_PROVIDER", "LLM_MAX_PER_MIN"] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(async () => {
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  resetLlmState();
  await resetMatches();
  await createMatch("demo", { looping: true });
});
afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  vi.unstubAllGlobals();
  setEventPublisher(undefined);
  resetLlmState();
});
afterAll(async () => {
  await getPool().end();
});

const facts = (over: Partial<Ball> = {}): Ball => ({
  seq: 1, innings: 1, over: 3, ballInOver: 2, batsman: "Kohli", bowler: "Starc", runs: 0, extraType: null, extraRuns: 0,
  isLegal: true, isWicket: false, wicketKind: null, commentary: null, ...over,
});

// A fake reply in the shape each provider answers with.
const gemini = (text: string) => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });
const groq = (text: string) => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ choices: [{ message: { content: text } }] }) });
const failing = (status: number) => ({ ok: false, status, headers: new Headers(), json: async () => ({}) });

// ---------- the built-in line ----------

describe("built-in commentary", () => {
  it("describes every kind of ball using only that ball's own facts", () => {
    const cases: [Partial<Ball>, RegExp][] = [
      [{ isWicket: true, wicketKind: "bowled" }, /OUT.*(Starc|Kohli)/],
      [{ isWicket: true, wicketKind: "caught" }, /OUT/],
      [{ isWicket: true, wicketKind: "lbw" }, /OUT.*lbw/i],
      [{ isWicket: true, wicketKind: "run out" }, /run out/i],
      [{ isWicket: true, wicketKind: "stumped" }, /stumped/i],
      [{ runs: 6 }, /SIX/],
      [{ runs: 4 }, /FOUR/],
      [{ runs: 1 }, /single/i],
      [{ runs: 2 }, /two/i],
      [{ runs: 3 }, /three/i],
      [{ runs: 0 }, /dot|no run/i],
      [{ extraType: "wide", extraRuns: 1, isLegal: false }, /wide/i],
      [{ extraType: "noball", extraRuns: 1, isLegal: false }, /no-ball/i],
      [{ extraType: "bye", extraRuns: 1 }, /bye/i],
      [{ extraType: "legbye", extraRuns: 1 }, /leg bye/i],
    ];
    for (const [over, expected] of cases) {
      const line = templateCommentary(facts(over));
      expect(line, JSON.stringify(over)).toMatch(expected);
      expect(line).not.toMatch(/undefined|null|NaN/);
    }
  });

  it("gives the same ball the same line, and different balls some variety", () => {
    expect(templateCommentary(facts({ runs: 4 }))).toBe(templateCommentary(facts({ runs: 4 })));
    const lines = new Set<string>();
    for (let over = 0; over < 20; over++) for (let b = 1; b <= 6; b++) lines.add(templateCommentary(facts({ over, ballInOver: b, runs: 0 })));
    expect(lines.size).toBeGreaterThan(1);
  });

  it("never mentions a score, total or any other player", () => {
    for (const runs of [0, 1, 2, 3, 4, 6]) {
      const line = templateCommentary(facts({ runs }));
      expect(line).not.toMatch(/\b(total|score|all out|century|fifty|record)\b/i);
    }
  });

  it("every ball the match saves already carries a line, and the API returns it", async () => {
    const rng = seededRng(3);
    for (let i = 0; i < 25; i++) await bowlNextBall("demo", rng);
    const res = await getBalls(get("/api/matches/demo/balls?since=0"), ctx("demo"));
    const { balls } = await res.json();
    expect(balls).toHaveLength(25);
    for (const b of balls) expect(typeof b.commentary === "string" && b.commentary.length > 4, `ball ${b.seq}`).toBe(true);
  });

  it("gives a ball saved without a line (an older ball) its built-in line when it is read", async () => {
    await getPool().query(
      `INSERT INTO balls (match_id, seq, innings, over, ball_in_over, batsman, bowler, runs, is_legal)
       VALUES ('demo', 1, 1, 0, 1, 'Aarav Sharma', 'Lucas Murray', 6, true)`,
    );
    const { balls } = await (await getBalls(get("/api/matches/demo/balls?since=0"), ctx("demo"))).json();
    expect(balls[0].commentary).toMatch(/SIX/);
    // ... and nothing was written to the database by reading it
    expect((await getPool().query("SELECT commentary FROM balls WHERE seq = 1")).rows[0].commentary).toBeNull();
  });

  it("only wickets, boundaries and the end of an over count as notable", () => {
    expect(isNotable(facts({ isWicket: true }))).toBe(true);
    expect(isNotable(facts({ runs: 4 }))).toBe(true);
    expect(isNotable(facts({ runs: 6 }))).toBe(true);
    expect(isNotable(facts({ ballInOver: 6 }))).toBe(true);
    expect(isNotable(facts({ ballInOver: 6, isLegal: false }))).toBe(false); // a wide is not the end of an over
    expect(isNotable(facts({ runs: 1 }))).toBe(false);
    expect(isNotable(facts({ runs: 0 }))).toBe(false);
  });
});

// ---------- checking what an AI wrote ----------

describe("acceptableLine", () => {
  it("accepts a clean line and tidies quotes and spaces", () => {
    expect(acceptableLine('  "Cracked away through the covers for a boundary."  ', facts({ runs: 4 }))).toBe(
      "Cracked away through the covers for a boundary.",
    );
    expect(acceptableLine("Starc gets him, caught at long on!", facts({ isWicket: true, wicketKind: "caught" }))).not.toBeNull();
  });

  it("rejects empty, too long, multi-line or numeric text", () => {
    expect(acceptableLine(null, facts())).toBeNull();
    expect(acceptableLine("Hm.", facts())).toBeNull();
    expect(acceptableLine("x".repeat(101), facts())).toBeNull();
    expect(acceptableLine("First line\nSecond line", facts())).toBeNull();
    expect(acceptableLine("That takes him to 50 now.", facts({ runs: 1 }))).toBeNull(); // an invented number
  });

  it("keeps lines short at any cost: more than 14 words is thrown away, never cut", () => {
    const tooLong = "Cracked away through the covers, racing over the rope and the fielders can only watch";
    expect(tooLong.split(" ")).toHaveLength(15);
    expect(acceptableLine(tooLong, facts({ runs: 4 }))).toBeNull();
    expect(acceptableLine("Cracked away through the covers, racing over the rope for four!", facts({ runs: 4 }))).not.toBeNull();
  });

  it("rejects lines that contradict the ball", () => {
    expect(acceptableLine("What a wicket, he is out!", facts({ runs: 1 }))).toBeNull(); // no wicket fell
    expect(acceptableLine("Beaten, but safe for now.", facts({ isWicket: true, wicketKind: "bowled" }))).toBeNull(); // a wicket fell
    expect(acceptableLine("Four more, lovely boundary.", facts({ runs: 1 }))).toBeNull();
    expect(acceptableLine("Into the stands for six!", facts({ runs: 4 }))).toBeNull();
    expect(acceptableLine("Defended quietly, nothing to see here.", facts({ runs: 6 }))).toBeNull(); // a six that does not sound like one
  });
});

// ---------- the model client ----------

describe("askLlm", () => {
  it("does nothing, and makes no request, when no key is set", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(llmConfigured()).toBe(false);
    expect(await askLlm({ system: "s", prompt: "p" })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends the Gemini key in a header, never in the address", async () => {
    process.env.GEMINI_API_KEY = "secret-gemini-key";
    const fetchMock = vi.fn(async () => gemini("Hello there"));
    vi.stubGlobal("fetch", fetchMock);
    expect(await askLlm({ system: "s", prompt: "p" })).toBe("Hello there");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain("secret-gemini-key");
    expect((init.headers as Record<string, string>)["x-goog-api-key"]).toBe("secret-gemini-key");
    // The default (3.x) model can only turn its thinking down to "minimal"
    expect(JSON.parse(init.body as string).generationConfig.thinkingConfig).toEqual({ thinkingLevel: "minimal" });
  });

  it("switches thinking off for an older 2.5 Gemini model", async () => {
    process.env.GEMINI_API_KEY = "secret-gemini-key";
    process.env.GEMINI_MODEL = "gemini-2.5-flash";
    try {
      const fetchMock = vi.fn(async () => gemini("Hello there"));
      vi.stubGlobal("fetch", fetchMock);
      await askLlm({ system: "s", prompt: "p" });
      const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
      expect(JSON.parse(init.body as string).generationConfig.thinkingConfig).toEqual({ thinkingBudget: 0 });
    } finally {
      delete process.env.GEMINI_MODEL;
    }
  });

  it("keeps a Groq gpt-oss model's reasoning short and gives it room of its own", async () => {
    process.env.GROQ_API_KEY = "secret-groq-key";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "Hi" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await askLlm({ system: "s", prompt: "p", maxTokens: 60, task: "moderation" })).toBe("Hi");
    const body = JSON.parse((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body as string);
    expect(body.model).toBe("openai/gpt-oss-20b");
    expect(body.reasoning_effort).toBe("low");
    expect(body.max_tokens).toBe(260);
  });

  it("falls back to Groq when Gemini is out of quota, then rests Gemini", async () => {
    process.env.GEMINI_API_KEY = "g";
    process.env.GROQ_API_KEY = "q";
    const fetchMock = vi.fn(async (url: string) => (url.includes("googleapis") ? failing(429) : groq("From Groq")));
    vi.stubGlobal("fetch", fetchMock);

    expect(await askLlm({ system: "s", prompt: "p" })).toBe("From Groq");
    expect(fetchMock).toHaveBeenCalledTimes(2); // tried Gemini, then Groq

    expect(await askLlm({ system: "s", prompt: "p" })).toBe("From Groq");
    expect(fetchMock).toHaveBeenCalledTimes(3); // Gemini is resting: straight to Groq
  });

  it("stops asking once the per-minute budget is used (commentary may use only half of it)", async () => {
    process.env.GROQ_API_KEY = "q";
    process.env.LLM_MAX_PER_MIN = "4"; // half of 4 is left for anything that is not moderation
    const fetchMock = vi.fn(async () => groq("ok line"));
    vi.stubGlobal("fetch", fetchMock);
    expect(await askLlm({ system: "s", prompt: "p" })).toBe("ok line");
    expect(await askLlm({ system: "s", prompt: "p" })).toBe("ok line");
    expect(await askLlm({ system: "s", prompt: "p" })).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("gives up on a model that is too slow, and on a crash", async () => {
    process.env.GROQ_API_KEY = "q";
    vi.stubGlobal(
      "fetch",
      vi.fn((_url: string, init: RequestInit) => new Promise((_res, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted"))))),
    );
    const started = Date.now();
    expect(await askLlm({ system: "s", prompt: "p", timeoutMs: 80 })).toBeNull();
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

// ---------- the AI line in the live pipeline ----------

describe("AI commentary in the live pipeline", () => {
  async function saveBall(over: Partial<Ball>) {
    const raw = facts(over);
    const saved = await insertBall("demo", { ...raw, commentary: templateCommentary(raw) });
    if (!saved) throw new Error("not saved");
    return saved;
  }
  const lineInDb = async (seq: number) =>
    (await getPool().query("SELECT commentary FROM balls WHERE match_id = 'demo' AND seq = $1", [seq])).rows[0].commentary as string;

  it("replaces the built-in line with the AI's line and tells everyone", async () => {
    process.env.GEMINI_API_KEY = "g";
    vi.stubGlobal("fetch", vi.fn(async () => gemini("Launched high into the stands!")));
    const events: object[] = [];
    setEventPublisher((_m, e) => events.push(e));

    const ball = await saveBall({ runs: 6 });
    enrichCommentary("demo", ball);
    await flushCommentary();

    expect(await lineInDb(ball.seq)).toBe("Launched high into the stands!");
    expect(events).toEqual([{ type: "commentary", matchId: "demo", seq: ball.seq, commentary: "Launched high into the stands!" }]);
  });

  it("keeps the built-in line when the AI's line is unusable", async () => {
    process.env.GEMINI_API_KEY = "g";
    vi.stubGlobal("fetch", vi.fn(async () => gemini("He has now scored 57 runs!")));
    const events: object[] = [];
    setEventPublisher((_m, e) => events.push(e));

    const ball = await saveBall({ runs: 4 });
    enrichCommentary("demo", ball);
    await flushCommentary();
    expect(await lineInDb(ball.seq)).toBe(ball.commentary);
    expect(events).toEqual([]);
  });

  it("does not ask the AI when nobody is watching the match", async () => {
    process.env.GEMINI_API_KEY = "g";
    const fetchMock = vi.fn(async () => gemini("Launched high into the stands!"));
    vi.stubGlobal("fetch", fetchMock);
    let watching = 0;
    setWatcherCounter(() => watching);
    try {
      const quiet = await saveBall({ runs: 6 });
      enrichCommentary("demo", quiet);
      await flushCommentary();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(await lineInDb(quiet.seq)).toBe(quiet.commentary); // keeps its built-in line

      watching = 1; // a fan opens the match
      const seen = await saveBall({ runs: 6 });
      enrichCommentary("demo", seen);
      await flushCommentary();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(await lineInDb(seen.seq)).toBe("Launched high into the stands!");
    } finally {
      setWatcherCounter(undefined);
    }
  });

  it("asks for a short line with the writing model, not moderation's", async () => {
    process.env.GROQ_API_KEY = "q";
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: "Launched high into the stands!" } }] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    enrichCommentary("demo", await saveBall({ runs: 6 }));
    await flushCommentary();
    const body = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(body.model).toBe("qwen/qwen3.8-27b");
    expect(body.max_tokens).toBe(40);
    expect(body.messages[0].content).toContain("at most 12 words");
  });

  it("does not ask the AI about ordinary balls", async () => {
    process.env.GEMINI_API_KEY = "g";
    const fetchMock = vi.fn(async () => gemini("anything"));
    vi.stubGlobal("fetch", fetchMock);
    enrichCommentary("demo", await saveBall({ runs: 1 }));
    await flushCommentary();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never makes the ball wait for a slow AI", async () => {
    process.env.GEMINI_API_KEY = "g";
    // an AI that hangs until the client gives up (like a real overloaded model)
    const fetchMock = vi.fn(
      (_url: string, init: RequestInit) => new Promise((_res, rej) => init.signal?.addEventListener("abort", () => rej(new Error("aborted")))),
    );
    vi.stubGlobal("fetch", fetchMock);

    const rng = seededRng(1);
    const bowled: Ball[] = [];
    let slowest = 0;
    for (let i = 0; i < 30; i++) {
      const started = Date.now();
      const ball = await bowlNextBall("demo", rng);
      slowest = Math.max(slowest, Date.now() - started);
      if (ball) bowled.push(ball);
    }
    expect(bowled.some((b) => isNotable(b))).toBe(true);
    expect(fetchMock).toHaveBeenCalled(); // the AI really was asked, and is still "thinking"
    expect(slowest).toBeLessThan(500); // yet no ball was held up by it

    // every ball is complete with its built-in line while the AI is still hanging
    const { rows } = await getPool().query("SELECT commentary FROM balls WHERE match_id = 'demo'");
    expect(rows).toHaveLength(30);
    expect(rows.every((r) => typeof r.commentary === "string" && r.commentary.length > 4)).toBe(true);
    await flushCommentary(); // the timeout ends the waiting jobs
  }, 15000);
});
