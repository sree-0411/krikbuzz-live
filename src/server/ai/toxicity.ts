// The toxicity model's part of moderation. The model itself is loaded in the background by
// toxicityRuntime.ts and found here through globalThis.
export interface ToxicityScorer {
  score(text: string): Promise<Record<string, number>>;
}

const g = globalThis as unknown as { __krikbuzzToxicity?: ToxicityScorer };

// The model's six scores, turned into one of three bands (chosen from a 75-message test, see README):
//  - block:  clearly toxic (toxic >= 0.90), a threat, hate or severe abuse
//  - unsure: the noisy middle (any harmful score from 0.40), where the model is often wrong both ways.
//            A language model decides these when one is available
//  - ok:     everything else
// `score` is the highest harmful score; the stricter fallback rule (used when the language model is
// out of budget or too slow) blocks unsure messages from STRICT_FALLBACK_BAR upwards.
export const BLOCK_BAR = 0.9;
export const UNSURE_BAR = 0.4;
export const STRICT_FALLBACK_BAR = 0.75;

export interface Judgement {
  level: "block" | "unsure" | "ok";
  score: number;
}

export function judgeToxicity(s: Record<string, number>): Judgement {
  const v = (k: string) => s[k] ?? 0;
  const score = Math.max(v("toxic"), v("insult"), v("threat"), v("identity_hate"), v("severe_toxic"));
  if (v("toxic") >= BLOCK_BAR || v("threat") >= 0.7 || v("identity_hate") >= 0.5 || v("severe_toxic") >= 0.5) {
    return { level: "block", score };
  }
  return { level: score >= UNSURE_BAR ? "unsure" : "ok", score };
}

// A model that is slow must not hold up the chat: past this we give up and let the other checks decide.
const timeoutMs = () => Number(process.env.MODERATION_MODEL_TIMEOUT_MS) || 1200;

// Scores a message with the model, or null when the model is not loaded (still starting, or it failed),
// errors or is too slow. Then the word list alone decides: the chat never stops working.
export async function scoreToxicity(text: string): Promise<Judgement | null> {
  const scorer = g.__krikbuzzToxicity;
  if (!scorer) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const scores = await Promise.race([
      scorer.score(text),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("model too slow")), timeoutMs());
      }),
    ]);
    return judgeToxicity(scores);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
