import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startToxicityModel } from "@/server/ai/toxicityRuntime";
import type { ToxicityScorer } from "@/server/ai/toxicity";
import { moderate } from "@/server/chat/moderation";
import { resetDecisionCache } from "@/server/chat/decisionCache";

// 75 chat messages, 35 abusive and 40 fine (harsh opinions, violent cricket slang, worried fans...).
// The word list and the REAL toxicity model together, with no language model, must keep catching at least
// as much abuse as when the bars were chosen, without wrongly blocking normal fan talk.
// Needs the model files:   RUN_MODEL_TESTS=1 npm test
type Item = { text: string; abusive: boolean; kind: string };
const set: Item[] = JSON.parse(readFileSync("tests/fixtures/moderation-set.json", "utf8"));
const g = globalThis as unknown as { __krikbuzzToxicity?: ToxicityScorer };
const saved = { gemini: process.env.GEMINI_API_KEY, groq: process.env.GROQ_API_KEY };

describe.skipIf(!process.env.RUN_MODEL_TESTS)("the moderation test set", () => {
  beforeAll(async () => {
    delete process.env.GEMINI_API_KEY; // without a language model: what is always there
    delete process.env.GROQ_API_KEY;
    resetDecisionCache();
    await startToxicityModel();
  }, 120_000);
  afterAll(() => {
    g.__krikbuzzToxicity = undefined;
    if (saved.gemini !== undefined) process.env.GEMINI_API_KEY = saved.gemini;
    if (saved.groq !== undefined) process.env.GROQ_API_KEY = saved.groq;
  });

  it("catches at least 22 of 35 abusive messages and wrongly blocks no fine one", async () => {
    const missed: string[] = [];
    const wronglyBlocked: string[] = [];
    for (const item of set) {
      const allowed = (await moderate(item.text)).allowed;
      if (item.abusive && allowed) missed.push(item.text);
      if (!item.abusive && !allowed) wronglyBlocked.push(item.text);
    }
    const caught = set.filter((i) => i.abusive).length - missed.length;
    console.log(`caught ${caught}/35; missed: ${missed.join(" | ")}`);
    expect(wronglyBlocked).toEqual([]);
    expect(caught).toBeGreaterThanOrEqual(22);
  });
});
