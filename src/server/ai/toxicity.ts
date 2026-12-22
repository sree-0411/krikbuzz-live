import type { ModerationLayer, Verdict } from "../chat/moderation";

// The moderation layer that asks the toxicity model. The model itself is loaded in the background by
// toxicityRuntime.ts and found here through globalThis. While it is not loaded (still starting, or it failed),
// this layer says "no objection" and the word list alone decides: the chat never stops working.
export interface ToxicityScorer {
  score(text: string): Promise<Record<string, number>>;
}

const g = globalThis as unknown as { __krikbuzzToxicity?: ToxicityScorer };

export type Judgement = "block" | "unsure" | "ok";

// Turns the model's six scores into a decision.
//  - clearly toxic, a threat, hate or severe abuse -> block
//  - somewhat toxic ("that was a stupid shot" scores about 0.6) -> unsure: allowed, but a second opinion is asked if one is available
//  - anything else -> fine
export function judgeToxicity(s: Record<string, number>): Judgement {
  const v = (k: string) => s[k] ?? 0;
  if (v("toxic") >= 0.85 || v("threat") >= 0.7 || v("identity_hate") >= 0.5 || v("severe_toxic") >= 0.5) return "block";
  if (v("toxic") >= 0.5 || v("insult") >= 0.4) return "unsure";
  return "ok";
}

const BLOCKED: Verdict = {
  allowed: false,
  layer: "model",
  reason: "That message looks abusive, so it was not posted. Please keep the chat friendly.",
};

// A model that is slow must not hold up the chat: past this we give up and let the other layers decide.
const timeoutMs = () => Number(process.env.MODERATION_MODEL_TIMEOUT_MS) || 1200;

export const modelLayer: ModerationLayer = {
  name: "model",
  async check(text) {
    const scorer = g.__krikbuzzToxicity;
    if (!scorer) return { allowed: true };
    try {
      const scores = await Promise.race([
        scorer.score(text),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("model too slow")), timeoutMs())),
      ]);
      const judgement = judgeToxicity(scores);
      if (judgement === "block") return BLOCKED;
      return judgement === "unsure" ? { allowed: true, unsure: true } : { allowed: true };
    } catch {
      return { allowed: true };
    }
  },
};
