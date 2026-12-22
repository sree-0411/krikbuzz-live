import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/server/db/pool";
import { POST as sendChat } from "@/app/api/matches/[id]/chat/route";
import { moderate } from "@/server/chat/moderation";
import { judgeToxicity, modelLayer, type ToxicityScorer } from "@/server/ai/toxicity";
import { resetLlmState } from "@/server/ai/llm";
import { createMatch, ctx, makeFan, post, resetMatches, resetUsers } from "./helpers";

const g = globalThis as unknown as { __krikbuzzToxicity?: ToxicityScorer };
const ENV = ["GEMINI_API_KEY", "GROQ_API_KEY", "MODERATION_MODEL_TIMEOUT_MS"] as const;
const saved: Record<string, string | undefined> = {};

// A text that the word list lets through, so only the smarter layers can object.
const POLITE_LOOKING = "nobody here enjoys your company";

beforeEach(async () => {
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  resetLlmState();
  await resetMatches();
  await resetUsers();
  await createMatch("demo", { looping: true });
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  g.__krikbuzzToxicity = undefined;
  vi.unstubAllGlobals();
  resetLlmState();
});
afterAll(async () => {
  await getPool().end();
});

const scorer = (scores: Record<string, number> | (() => Promise<Record<string, number>>)): ToxicityScorer & { calls: number } => {
  const s = { calls: 0, score: async () => (s.calls++, typeof scores === "function" ? scores() : scores) };
  return s;
};
const gemini = (text: string) => ({ ok: true, status: 200, headers: new Headers(), json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) });

describe("what the model's scores mean", () => {
  it("blocks clear abuse, threats and hate; flags borderline; allows the rest", () => {
    expect(judgeToxicity({ toxic: 0.99, insult: 0.92 })).toBe("block");
    expect(judgeToxicity({ toxic: 0.8, threat: 0.76 })).toBe("block"); // "I hope you die"
    expect(judgeToxicity({ toxic: 0.3, identity_hate: 0.6 })).toBe("block");
    expect(judgeToxicity({ toxic: 0.6, obscene: 0.09 })).toBe("unsure"); // "that was a stupid shot"
    expect(judgeToxicity({ toxic: 0.2, insult: 0.45 })).toBe("unsure");
    expect(judgeToxicity({ toxic: 0.01 })).toBe("ok");
    expect(judgeToxicity({})).toBe("ok");
  });
});

describe("the model layer", () => {
  it("does nothing while the model is not loaded (the word list still protects the chat)", async () => {
    expect(await modelLayer.check("anything")).toEqual({ allowed: true });
    expect((await moderate("you idiot")).allowed).toBe(false); // the word list alone
    expect((await moderate("great six")).allowed).toBe(true);
  });

  it("blocks what the model scores as clearly toxic, even when the word list misses it", async () => {
    expect((await moderate(POLITE_LOOKING)).allowed).toBe(true); // no model: let through
    g.__krikbuzzToxicity = scorer({ toxic: 0.97, insult: 0.9 });
    const verdict = await moderate(POLITE_LOOKING);
    expect(verdict).toMatchObject({ allowed: false, layer: "model" });
  });

  it("is not asked at all when the word list already blocked the message", async () => {
    const s = scorer({ toxic: 0.01 });
    g.__krikbuzzToxicity = s;
    expect((await moderate("you idiot")).allowed).toBe(false);
    expect(s.calls).toBe(0);
  });

  it("lets a message through when the model errors or is too slow", async () => {
    g.__krikbuzzToxicity = scorer(async () => {
      throw new Error("model crashed");
    });
    expect((await moderate(POLITE_LOOKING)).allowed).toBe(true);

    process.env.MODERATION_MODEL_TIMEOUT_MS = "60";
    g.__krikbuzzToxicity = scorer(() => new Promise(() => {}));
    const started = Date.now();
    expect((await moderate(POLITE_LOOKING)).allowed).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("the language-model layer for borderline messages", () => {
  it("asks only when the model is unsure, and blocks when it says ABUSIVE", async () => {
    process.env.GEMINI_API_KEY = "g";
    const fetchMock = vi.fn(async () => gemini("ABUSIVE"));
    vi.stubGlobal("fetch", fetchMock);

    g.__krikbuzzToxicity = scorer({ toxic: 0.01 });
    expect((await moderate(POLITE_LOOKING)).allowed).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled(); // the model was sure: no call

    g.__krikbuzzToxicity = scorer({ toxic: 0.6 });
    expect(await moderate(POLITE_LOOKING)).toMatchObject({ allowed: false, layer: "llm" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows the message when the language model says OK", async () => {
    process.env.GEMINI_API_KEY = "g";
    vi.stubGlobal("fetch", vi.fn(async () => gemini("OK")));
    g.__krikbuzzToxicity = scorer({ toxic: 0.6 });
    expect((await moderate("that was a stupid shot")).allowed).toBe(true);
  });

  it("allows a borderline message when no key is configured, or when the AI is down", async () => {
    g.__krikbuzzToxicity = scorer({ toxic: 0.6 });
    expect((await moderate("that was a stupid shot")).allowed).toBe(true); // no key

    process.env.GEMINI_API_KEY = "g";
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, headers: new Headers(), json: async () => ({}) })));
    expect((await moderate("that was a stupid shot")).allowed).toBe(true); // AI failed: fail open
  });
});

describe("chat uses all the layers", () => {
  it("refuses a message only the model objects to (422) and never saves it", async () => {
    g.__krikbuzzToxicity = scorer({ toxic: 0.97 });
    const fan = await makeFan("Asha");
    const res = await sendChat(post("/api/matches/demo/chat", { text: POLITE_LOOKING }, fan.token), ctx("demo"));
    expect(res.status).toBe(422);
    const { rows } = await getPool().query("SELECT COUNT(*)::int AS n FROM chat_messages");
    expect(rows[0].n).toBe(0);
  });
});
