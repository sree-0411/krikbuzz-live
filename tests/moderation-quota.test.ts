import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getPool } from "@/server/db/pool";
import { POST as sendChat } from "@/app/api/matches/[id]/chat/route";
import type { ToxicityScorer } from "@/server/ai/toxicity";
import { resetLlmState } from "@/server/ai/llm";
import { resetAiBatcher } from "@/server/ai/llmModeration";
import { resetChatMemory } from "@/server/chat/memory";
import { resetDecisionCache } from "@/server/chat/decisionCache";
import { recheckQueueSize, resetRecheck } from "@/server/chat/recheck";
import { flushReviews } from "@/server/chat/reviewLog";
import { createMatch, ctx, makeFan, post, resetMatches, resetUsers } from "./helpers";

// 50 fans chatting at once against a language model with a tiny free quota.
// The AI must never make chat slow or broken, and obvious abuse must always be refused.

const g = globalThis as unknown as { __krikbuzzToxicity?: ToxicityScorer };

function resetAll() {
  resetLlmState();
  resetAiBatcher();
  resetChatMemory();
  resetDecisionCache();
  resetRecheck();
}

beforeEach(async () => {
  resetAll();
  process.env.GROQ_API_KEY = "q";
  await resetMatches();
  await resetUsers();
  await createMatch("demo", { looping: true });
});
afterEach(() => {
  delete process.env.GROQ_API_KEY;
  g.__krikbuzzToxicity = undefined;
  vi.unstubAllGlobals();
  resetAll();
});
afterAll(async () => {
  await getPool().end();
});

describe("50 fans chatting at once with a small AI quota", () => {
  // QUOTA: the pretend provider answers this many requests, then only "429 too many requests".
  // 8 is enough for batching and the per-fan allowance to show; 2 runs out in the middle of the burst.
  it.each([8, 2])("with a quota of %i requests: stays fast, refuses abuse, spends the quota carefully, falls back when it runs out", async (QUOTA) => {
    // the toxicity model: "hmm" messages are borderline (0.6), "grr" ones borderline-high (0.8), the rest clean
    g.__krikbuzzToxicity = {
      score: async (text: string) => ({ toxic: text.includes("grr") ? 0.8 : text.includes("hmm") ? 0.6 : 0.01 }),
    };

    let calls = 0;
    let itemsAsked = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const n = ++calls; // this request's own number
        await new Promise((r) => setTimeout(r, 200)); // a realistic answer time
        if (n > QUOTA) return { ok: false, status: 429, headers: new Headers(), json: async () => ({}) };
        const msgs: { id: number; text: string }[] = JSON.parse(JSON.parse(String(init.body)).messages[1].content).messages;
        itemsAsked += msgs.length;
        const results = msgs.map((m) => ({ id: m.id, label: m.text.includes("grr") ? "abuse" : "allow", target: "person" }));
        return { ok: true, status: 200, headers: new Headers(), json: async () => ({ choices: [{ message: { content: JSON.stringify({ results }) } }] }) };
      }),
    );

    const fans = await Promise.all(Array.from({ length: 50 }, (_, i) => makeFan(`Fan${i}`, `fan${i}@example.com`)));
    // 40 ordinary fans send 5 messages each (the most the rate limit allows), 2 of them borderline.
    // 10 abusive fans send an insult and a borderline-high message.
    const plan: { token: string; text: string; expect: number[] }[] = [];
    fans.forEach((fan, i) => {
      const msgs =
        i < 40
          ? [["great shot", [201]], [`come on india ${i}`, [201]], [`hmm ${i} maybe`, [201]], [`hmm ${i} again`, [201]], [`well played ${i}`, [201]]]
          : [["you idiot", [422]], [`grr ${i}`, [422]]];
      for (const [text, statuses] of msgs) plan.push({ token: fan.token, text: text as string, expect: statuses as number[] });
    });

    const results = await Promise.all(
      plan.map(async (p) => {
        const started = Date.now();
        const res = await sendChat(post("/api/matches/demo/chat", { text: p.text }, p.token), ctx("demo"));
        return { ...p, status: res.status, ms: Date.now() - started };
      }),
    );
    await flushReviews();

    const wrong = results.filter((r) => !r.expect.includes(r.status));
    expect(wrong.map((r) => `${r.text} -> ${r.status}`)).toEqual([]); // nothing failed, abuse always refused
    const times = results.map((r) => r.ms).sort((a, b) => a - b);
    const p95 = times[Math.floor(times.length * 0.95)];
    console.log(`quota ${QUOTA}, 210 messages: median ${times[Math.floor(times.length / 2)]} ms, p95 ${p95} ms, slowest ${times.at(-1)} ms; ${calls} AI requests, ${itemsAsked} messages judged by the AI, ${recheckQueueSize()} queued for a later check`);
    expect(times.at(-1)).toBeLessThan(3000); // the 1.2 s AI limit plus 210 database writes at once

    // the quota: at most one AI check per fan, sent in batches, and no hammering after a 429
    const borderline = plan.filter((p) => p.text.includes("hmm") || p.text.includes("grr")).length; // 90
    // after the quota ran out, only the requests already on their way (at most 2 at a time) got a 429;
    // then the provider was left to rest and nothing more was sent
    expect(calls).toBeLessThanOrEqual(QUOTA + 2);
    expect(calls).toBeLessThan(borderline / 5);
    expect(itemsAsked).toBeLessThanOrEqual(50);
    // with enough quota, batching lets a handful of requests judge EVERY ordinary fan's first borderline message
    // (plus an abusive fan's, if it arrives before that fan's insult has earned a strike)
    if (QUOTA >= 8) expect(itemsAsked).toBeGreaterThanOrEqual(40);
    // borderline messages the AI could not judge (second ones per fan, or after the quota ran out)
    // were allowed for now and queued for a background check
    expect(recheckQueueSize()).toBeGreaterThanOrEqual(40);

    // with the quota gone, obvious abuse is still refused at once
    const late = await makeFan("Late", "late@example.com");
    const started = Date.now();
    const res = await sendChat(post("/api/matches/demo/chat", { text: "f*ck this team" }, late.token), ctx("demo"));
    expect(res.status).toBe(422);
    expect(Date.now() - started).toBeLessThan(200);
  }, 60_000);
});
