import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/server/db/pool";
import { POST as sendChat } from "@/app/api/matches/[id]/chat/route";
import { moderate } from "@/server/chat/moderation";
import { judgeToxicity, type ToxicityScorer } from "@/server/ai/toxicity";
import { askLlmDetailed, resetLlmState } from "@/server/ai/llm";
import { aiRequestsSent, judgeWithAi, parseVerdicts, resetAiBatcher } from "@/server/ai/llmModeration";
import { chatMemory, resetChatMemory } from "@/server/chat/memory";
import { resetDecisionCache } from "@/server/chat/decisionCache";
import { recheckNow, recheckQueueSize, resetRecheck } from "@/server/chat/recheck";
import { flushReviews } from "@/server/chat/reviewLog";
import { setEventPublisher } from "@/server/realtime/publish";
import { createMatch, ctx, makeFan, post, resetMatches, resetUsers } from "./helpers";

const g = globalThis as unknown as { __krikbuzzToxicity?: ToxicityScorer };
const ENV = ["GEMINI_API_KEY", "GROQ_API_KEY", "MODERATION_MODEL_TIMEOUT_MS", "LLM_MAX_PER_MIN", "GROQ_MAX_PER_MIN", "MODERATION_PROVIDER", "LLM_PROVIDER"] as const;
const saved: Record<string, string | undefined> = {};

// A text that the word list lets through, so only the smarter checks can object.
const POLITE_LOOKING = "nobody here enjoys your company";

function resetAll() {
  resetLlmState();
  resetAiBatcher();
  resetChatMemory();
  resetDecisionCache();
  resetRecheck();
}

beforeEach(async () => {
  for (const k of ENV) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  resetAll();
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
  setEventPublisher(undefined);
  vi.unstubAllGlobals();
  resetAll();
});
afterAll(async () => {
  await getPool().end();
});

// A pretend toxicity model: a fixed score, or a score chosen by the text.
const scorer = (scores: Record<string, number> | ((text: string) => Record<string, number>)): ToxicityScorer & { calls: number } => {
  const s = {
    calls: 0,
    score: async (text: string) => {
      s.calls++;
      return typeof scores === "function" ? scores(text) : scores;
    },
  };
  return s;
};

// A pretend Groq that reads the JSON request and labels each message with `rule`.
type Sent = { id: number; text: string; recent_chat: string[] };
function fakeGroq(rule: (text: string) => "abuse" | "allow", opts: { delayMs?: number; reply?: (msgs: Sent[]) => string } = {}) {
  const requests: Sent[][] = [];
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    const msgs: Sent[] = JSON.parse(body.messages[1].content).messages;
    requests.push(msgs);
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    const content =
      opts.reply?.(msgs) ?? JSON.stringify({ results: msgs.map((m) => ({ id: m.id, label: rule(m.text), target: "person" })) });
    return { ok: true, status: 200, headers: new Headers(), json: async () => ({ choices: [{ message: { content } }] }) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return { fetchMock, requests };
}

describe("what the model's scores mean", () => {
  it("blocks from 0.90 (and threats, hate, severe abuse), is unsure from 0.40, allows the rest", () => {
    expect(judgeToxicity({ toxic: 0.95 }).level).toBe("block");
    expect(judgeToxicity({ toxic: 0.88 }).level).toBe("unsure"); // "What a stupid shot..." scored 0.87: no longer blocked
    expect(judgeToxicity({ toxic: 0.3, threat: 0.76 }).level).toBe("block");
    expect(judgeToxicity({ toxic: 0.3, identity_hate: 0.6 }).level).toBe("block");
    expect(judgeToxicity({ toxic: 0.2, insult: 0.45 })).toEqual({ level: "unsure", score: 0.45 });
    expect(judgeToxicity({ toxic: 0.39 }).level).toBe("ok");
    expect(judgeToxicity({}).level).toBe("ok");
  });
});

describe("moderation without a language model", () => {
  it("uses the word list alone while the model is not loaded", async () => {
    expect((await moderate("you idiot")).allowed).toBe(false);
    expect((await moderate(POLITE_LOOKING)).allowed).toBe(true);
  });

  it("blocks what the model is sure about, and is not asked when the word list already blocked", async () => {
    const s = scorer({ toxic: 0.97 });
    g.__krikbuzzToxicity = s;
    expect(await moderate(POLITE_LOOKING)).toMatchObject({ allowed: false, layer: "model" });
    expect((await moderate("you idiot")).allowed).toBe(false);
    expect(s.calls).toBe(1);
  });

  it("allows unsure messages when no key is configured (as before)", async () => {
    g.__krikbuzzToxicity = scorer({ toxic: 0.8 });
    expect(await moderate(POLITE_LOOKING)).toEqual({ allowed: true });
  });

  it("lets a message through when the model errors or is too slow", async () => {
    g.__krikbuzzToxicity = { score: async () => Promise.reject(new Error("crash")) };
    expect((await moderate(POLITE_LOOKING)).allowed).toBe(true);
    process.env.MODERATION_MODEL_TIMEOUT_MS = "60";
    g.__krikbuzzToxicity = { score: () => new Promise(() => {}) };
    const started = Date.now();
    expect((await moderate("something else entirely")).allowed).toBe(true);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe("the language model decides unsure messages", () => {
  beforeEach(() => {
    process.env.GROQ_API_KEY = "q";
  });

  it("is asked only when the model is unsure, with recent chat as context, and its JSON answer decides", async () => {
    const { fetchMock, requests } = fakeGroq((t) => (t.includes("company") ? "abuse" : "allow"));
    g.__krikbuzzToxicity = scorer((t) => (t.includes("six") ? { toxic: 0.01 } : { toxic: 0.6 }));
    const fan = await makeFan("Asha");
    chatMemory().rememberMessage(fan.id, "demo", "did you see that drop");

    expect(await moderate("great six", { userId: fan.id, matchId: "demo" })).toEqual({ allowed: true });
    expect(fetchMock).not.toHaveBeenCalled(); // the model was sure

    expect(await moderate(POLITE_LOOKING, { userId: fan.id, matchId: "demo" })).toMatchObject({ allowed: false, layer: "ai" });
    expect(requests[0]).toEqual([{ id: 1, text: POLITE_LOOKING, recent_chat: ["did you see that drop"] }]);
    // strict JSON was requested, at temperature 0
    const body = JSON.parse(String(fetchMock.mock.calls[0][1].body));
    expect(body).toMatchObject({ response_format: { type: "json_object" }, temperature: 0 });
  });

  it("allows what the language model allows, and logs every decision next to the model's score", async () => {
    fakeGroq(() => "allow");
    g.__krikbuzzToxicity = scorer({ toxic: 0.7 });
    expect(await moderate("worst captaincy I have ever seen", { matchId: "demo" })).toEqual({ allowed: true });
    await flushReviews();
    const { rows } = await getPool().query("SELECT text, ai_label, source, disagrees, model_score FROM moderation_reviews");
    expect(rows).toEqual([
      { text: "worst captaincy I have ever seen", ai_label: "allow", source: "live", disagrees: true, model_score: expect.closeTo(0.7, 5) },
    ]);
  });

  it("asks Groq first for moderation, even when Gemini is first for everything else", async () => {
    process.env.GEMINI_API_KEY = "g";
    const { fetchMock } = fakeGroq(() => "allow");
    g.__krikbuzzToxicity = scorer({ toxic: 0.6 });
    await moderate(POLITE_LOOKING);
    expect(String(fetchMock.mock.calls[0][0])).toContain("api.groq.com");
  });

  it("falls back to the stricter rule when the answer is not the agreed JSON", async () => {
    fakeGroq(() => "allow", { reply: () => "Sure! This looks fine to me." });
    g.__krikbuzzToxicity = scorer({ toxic: 0.8 });
    expect(await moderate(POLITE_LOOKING)).toMatchObject({ allowed: false, layer: "fallback" });
  });

  it("never makes the fan wait more than about 1.2 seconds for a slow language model", async () => {
    fakeGroq(() => "abuse", { delayMs: 5000 });
    g.__krikbuzzToxicity = scorer((t) => ({ toxic: t.startsWith("high") ? 0.8 : 0.5 }));
    let started = Date.now();
    expect(await moderate("high score message")).toMatchObject({ allowed: false, layer: "fallback" }); // 0.80 >= 0.75
    expect(Date.now() - started).toBeLessThan(1600);
    started = Date.now();
    expect(await moderate("lower score message")).toEqual({ allowed: true, recheck: { score: 0.5 } }); // allowed for now
    expect(Date.now() - started).toBeLessThan(1600);
  });

  it("does not spend AI calls on a fan with a recent strike: the stricter local rule decides", async () => {
    const { fetchMock } = fakeGroq(() => "allow");
    g.__krikbuzzToxicity = scorer((t) => ({ toxic: t.startsWith("high") ? 0.8 : 0.5 }));
    const fan = await makeFan("Ravi");
    chatMemory().addStrike(fan.id);
    expect(await moderate("high score message", { userId: fan.id })).toMatchObject({ allowed: false, layer: "fallback" });
    expect(await moderate("this umpire is terrible", { userId: fan.id })).toEqual({ allowed: true, recheck: { score: 0.5 } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks the AI at most once per fan every 30 seconds; the next unsure message uses the stricter rule", async () => {
    const { fetchMock } = fakeGroq(() => "allow");
    g.__krikbuzzToxicity = scorer({ toxic: 0.5 });
    const fan = await makeFan("Meera");
    expect(await moderate("first borderline message", { userId: fan.id })).toEqual({ allowed: true });
    expect(await moderate("second borderline message", { userId: fan.id })).toEqual({ allowed: true, recheck: { score: 0.5 } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reuses a recent decision for the same text instead of asking again", async () => {
    const { fetchMock } = fakeGroq(() => "abuse");
    const s = scorer({ toxic: 0.6 });
    g.__krikbuzzToxicity = s;
    expect((await moderate(POLITE_LOOKING)).allowed).toBe(false);
    expect((await moderate("Nobody here ENJOYS your company!!")).allowed).toBe(false); // same words
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(s.calls).toBe(1);
  });
});

describe("abuse split across messages", () => {
  it("catches a word sent in pieces and a phrase cut in two, blocking only the newest message", async () => {
    const fan = await makeFan("Kiran");
    const m = chatMemory();
    m.rememberMessage(fan.id, "demo", "f");
    m.rememberMessage(fan.id, "demo", "u");
    expect(await moderate("ck", { userId: fan.id })).toMatchObject({ allowed: false, layer: "word-list" });

    resetChatMemory();
    chatMemory().rememberMessage(fan.id, "demo", "go kill");
    expect((await moderate("yourself", { userId: fan.id })).allowed).toBe(false);

    resetChatMemory();
    chatMemory().rememberMessage(fan.id, "demo", "what a game");
    expect((await moderate("so tense", { userId: fan.id })).allowed).toBe(true);
  });
});

describe("the AI budget", () => {
  it("keeps half of a moderation model's minute for live moderation", async () => {
    process.env.GROQ_API_KEY = "q";
    process.env.LLM_MAX_PER_MIN = "4";
    fakeGroq(() => "allow");
    // background re-checks use moderation's model but may only take half of its minute
    const ask = (purpose: "moderation" | "background") => askLlmDetailed({ system: "s", prompt: '{"messages":[]}', purpose, task: "moderation" });
    expect((await ask("background")).ok).toBe(true);
    expect((await ask("background")).ok).toBe(true);
    expect(await ask("background")).toEqual({ ok: false, reason: "busy" });
    expect((await ask("moderation")).ok).toBe(true); // live moderation still gets calls
    expect((await ask("moderation")).ok).toBe(true);
    expect(await ask("moderation")).toEqual({ ok: false, reason: "busy" });
  });

  it("gives writing (commentary, recaps, questions) its own Groq model, so it cannot use moderation's quota", async () => {
    process.env.GROQ_API_KEY = "q";
    process.env.LLM_MAX_PER_MIN = "2";
    const { fetchMock } = fakeGroq(() => "allow");
    const models = () => fetchMock.mock.calls.map((c) => JSON.parse(String((c[1] as RequestInit).body)).model);
    const write = () => askLlmDetailed({ system: "s", prompt: '{"messages":[]}' });
    expect((await write()).ok).toBe(true);
    expect(await write()).toEqual({ ok: false, reason: "busy" }); // writing's own half-minute is used up
    // ...and moderation's model is untouched: it still has its whole minute
    expect((await askLlmDetailed({ system: "s", prompt: '{"messages":[]}', purpose: "moderation" })).ok).toBe(true);
    expect((await askLlmDetailed({ system: "s", prompt: '{"messages":[]}', purpose: "moderation" })).ok).toBe(true);
    expect(models()).toEqual(["qwen/qwen3.8-27b", "openai/gpt-oss-20b", "openai/gpt-oss-20b"]);
  });

  it("keeps 30% of a moderation model's day for live moderation", async () => {
    process.env.GROQ_API_KEY = "q";
    process.env.LLM_MAX_PER_MIN = "100";
    process.env.GROQ_MAX_PER_DAY = "10";
    try {
      fakeGroq(() => "allow");
      const ask = (purpose: "moderation" | "background") => askLlmDetailed({ system: "s", prompt: '{"messages":[]}', purpose, task: "moderation" });
      for (let i = 0; i < 7; i++) expect((await ask("background")).ok).toBe(true);
      expect(await ask("background")).toEqual({ ok: false, reason: "busy" }); // 70% of 10 used by re-checks
      for (let i = 0; i < 3; i++) expect((await ask("moderation")).ok).toBe(true);
      expect(await ask("moderation")).toEqual({ ok: false, reason: "busy" }); // the whole day is used
    } finally {
      delete process.env.GROQ_MAX_PER_DAY;
    }
  });

  it("rests only the model that ran out, not the provider's other model", async () => {
    process.env.GROQ_API_KEY = "q";
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const model = JSON.parse(String(init.body)).model as string;
      seen.push(model);
      if (model.startsWith("qwen")) return new Response("{}", { status: 429 });
      return new Response(JSON.stringify({ choices: [{ message: { content: '{"results":[]}' } }] }), { status: 200 });
    }));
    expect(await askLlmDetailed({ system: "s", prompt: "p" })).toEqual({ ok: false, reason: "failed" }); // writing's model is out
    expect(await askLlmDetailed({ system: "s", prompt: "p" })).toEqual({ ok: false, reason: "busy" }); // and now resting
    expect((await askLlmDetailed({ system: "s", prompt: "p", purpose: "moderation" })).ok).toBe(true); // moderation unaffected
    expect(seen).toEqual(["qwen/qwen3.8-27b", "openai/gpt-oss-20b"]);
  });

  it("says why there is no answer", async () => {
    expect(await askLlmDetailed({ system: "s", prompt: "p" })).toEqual({ ok: false, reason: "no-key" });
  });
});

describe("batching under pressure", () => {
  it("sends one message at once when calm, and many waiting messages together when busy", async () => {
    process.env.GROQ_API_KEY = "q";
    const { requests } = fakeGroq(() => "allow", { delayMs: 150 });
    expect(await judgeWithAi({ text: "calm", recentChat: [] })).toMatchObject({ label: "allow" });
    expect(requests).toHaveLength(1);

    const answers = await Promise.all(Array.from({ length: 30 }, (_, i) => judgeWithAi({ text: `busy ${i}`, recentChat: [] })));
    expect(answers.every((a) => "label" in a && a.label === "allow")).toBe(true);
    // 2 go out at once, the other 28 wait and go in batches of up to 20
    expect(aiRequestsSent()).toBeLessThanOrEqual(1 + 4);
    expect(requests.slice(1).flat()).toHaveLength(30);
  });

  it("reads only the agreed JSON from a reply", () => {
    expect(parseVerdicts('{"results":[{"id":2,"label":"abuse","target":"group"},{"id":1,"label":"allow"}]}', 2)).toEqual([
      { label: "allow", target: "none" },
      { label: "abuse", target: "group" },
    ]);
    expect(parseVerdicts('Here you go: ```{"results":[{"id":1,"label":"abuse","target":"person"}]}```', 1)).toEqual([{ label: "abuse", target: "person" }]);
    expect(parseVerdicts('{"results":[{"id":1,"label":"maybe"},{"id":7,"label":"abuse"}]}', 1)).toEqual([null]);
    expect(parseVerdicts("not json", 2)).toEqual([null, null]);
  });
});

describe("the chat route", () => {
  it("refuses a message only the model objects to (422) and never saves it", async () => {
    g.__krikbuzzToxicity = scorer({ toxic: 0.97 });
    const fan = await makeFan("Asha");
    const res = await sendChat(post("/api/matches/demo/chat", { text: POLITE_LOOKING }, fan.token), ctx("demo"));
    expect(res.status).toBe(422);
    const { rows } = await getPool().query("SELECT COUNT(*)::int AS n FROM chat_messages");
    expect(rows[0].n).toBe(0);
  });

  it("mutes a fan for 60 seconds after 5 blocked messages, but abuse itself always gets 422", async () => {
    const fan = await makeFan("Spammer");
    const send = (text: string) => sendChat(post("/api/matches/demo/chat", { text }, fan.token), ctx("demo"));
    for (let i = 0; i < 4; i++) chatMemory().addStrike(fan.id); // four earlier blocked messages
    const fifth = await send("you idiot");
    expect(fifth.status).toBe(422); // the contract: abuse is refused with 422
    expect((await fifth.json()).error).toMatch(/muted for 60 seconds/);
    expect((await send("you moron")).status).toBe(422); // still 422 while muted
    const clean = await send("great six");
    expect(clean.status).toBe(403); // the mute refuses everything else
    expect(Number(clean.headers.get("Retry-After"))).toBeGreaterThan(50);
  });

  it("a few blocked messages do not stop a fan's normal messages", async () => {
    const fan = await makeFan("Hothead");
    const send = (text: string) => sendChat(post("/api/matches/demo/chat", { text }, fan.token), ctx("demo"));
    expect((await send("you idiot")).status).toBe(422);
    expect((await send("you moron")).status).toBe(422);
    expect((await send("you clown")).status).toBe(422);
    expect((await send("ok sorry, great six though")).status).toBe(201);
  });

  it("re-checks a message allowed only because the AI was busy, and removes it everywhere if abusive", async () => {
    process.env.GROQ_API_KEY = "q";
    g.__krikbuzzToxicity = scorer({ toxic: 0.5 });
    const events: object[] = [];
    setEventPublisher((_m, e) => events.push(e));
    const fan = await makeFan("Dev");
    const send = (text: string) => sendChat(post("/api/matches/demo/chat", { text }, fan.token), ctx("demo"));

    // the AI is unreachable: both messages are allowed for now and queued
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 500, headers: new Headers(), json: async () => ({}) })));
    const kept = await (await send("you play like my grandmother")).json();
    const removed = await (await send("everyone here hates you personally")).json();
    expect(recheckQueueSize()).toBe(2);

    // later the AI answers: one is fine, one is abuse
    resetLlmState();
    fakeGroq((t) => (t.includes("hates you") ? "abuse" : "allow"));
    await recheckNow();
    await flushReviews();

    const { rows } = await getPool().query("SELECT id FROM chat_messages ORDER BY id");
    expect(rows.map((r) => Number(r.id))).toEqual([kept.message.id]);
    expect(events).toContainEqual({ type: "chat_deleted", matchId: "demo", id: removed.message.id });
    expect(chatMemory().hasRecentStrike(fan.id)).toBe(true);
    expect(recheckQueueSize()).toBe(0);
    const reviews = await getPool().query("SELECT source, ai_label FROM moderation_reviews ORDER BY ai_label");
    expect(reviews.rows).toEqual([
      { source: "recheck", ai_label: "abuse" },
      { source: "recheck", ai_label: "allow" },
    ]);
  });
});
