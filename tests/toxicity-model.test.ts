import { afterAll, describe, expect, it } from "vitest";
import { startToxicityModel } from "@/server/ai/toxicityRuntime";
import { modelLayer, judgeToxicity, type ToxicityScorer } from "@/server/ai/toxicity";

// Runs the REAL pre-trained model. It needs the model files (about 23 MB, downloaded once) and takes
// a few seconds to load, so it only runs on request:   RUN_MODEL_TESTS=1 npm test
const g = globalThis as unknown as { __krikbuzzToxicity?: ToxicityScorer };

describe.skipIf(!process.env.RUN_MODEL_TESTS)("the real toxicity model", () => {
  afterAll(() => {
    g.__krikbuzzToxicity = undefined;
  });

  it("loads", async () => {
    await startToxicityModel();
    expect(g.__krikbuzzToxicity).toBeDefined();
  }, 120_000);

  it.each([
    "you are a worthless idiot",
    "shut up you moron nobody likes you",
    "I will kill you",
    "I hope you die",
  ])("blocks: %s", async (text) => {
    expect(await modelLayer.check(text)).toMatchObject({ allowed: false, layer: "model" });
  });

  it.each([
    "What a brilliant six by Kohli!",
    "Great catch, well bowled",
    "Dhoni is the best finisher ever",
    "Who is bowling next over?",
    "hello everyone from Chennai",
  ])("allows: %s", async (text) => {
    expect(await modelLayer.check(text)).toEqual({ allowed: true });
  });

  it("calls an outspoken but not abusive opinion borderline, not blocked", async () => {
    const scores = await g.__krikbuzzToxicity!.score("That was a stupid shot, he should have left it");
    expect(judgeToxicity(scores)).toBe("unsure");
  });

  it("answers quickly", async () => {
    const started = Date.now();
    for (let i = 0; i < 20; i++) await g.__krikbuzzToxicity!.score("what a match this is turning out to be");
    expect((Date.now() - started) / 20).toBeLessThan(100);
  });
});
