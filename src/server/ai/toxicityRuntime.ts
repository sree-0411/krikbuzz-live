import { TOXICITY_MODEL, TOXICITY_OPTIONS, modelCacheDir } from "./modelConfig";
import type { ToxicityScorer } from "./toxicity";

// Loads the toxicity model. ONLY the server entry (server.ts) imports this file, never the API routes:
// the model's native runtime cannot be bundled into them. The loaded model is parked on `globalThis`
// (like the ball publisher), which is how the chat route reaches it.
const g = globalThis as unknown as { __krikbuzzToxicity?: ToxicityScorer };

export async function startToxicityModel(): Promise<void> {
  if (g.__krikbuzzToxicity || process.env.DISABLE_TOXICITY_MODEL === "1") return;
  try {
    const started = Date.now();
    const { pipeline, env } = await import("@huggingface/transformers");
    env.cacheDir = modelCacheDir();
    const classify = await pipeline("text-classification", TOXICITY_MODEL, { ...TOXICITY_OPTIONS });

    // one message at a time: no need for more, each takes a few milliseconds
    let queue: Promise<unknown> = Promise.resolve();
    g.__krikbuzzToxicity = {
      score(text: string) {
        const run = queue.then(async () => {
          const out = (await classify(text.slice(0, 1000), { top_k: null })) as { label: string; score: number }[];
          return Object.fromEntries(out.map((o) => [o.label, o.score]));
        });
        queue = run.catch(() => undefined);
        return run;
      },
    };
    console.log(`> Toxicity model ready (${Date.now() - started} ms)`);
  } catch (err) {
    // The word list still protects the chat. Say so loudly, once.
    console.warn("> Toxicity model could not be loaded, chat moderation uses the word list only:", (err as Error).message);
  }
}
