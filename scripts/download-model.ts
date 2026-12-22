// Downloads the toxicity model into .models/ so the server finds it on disk instead of fetching it at
// startup. Runs as part of `npm run build`. It NEVER fails the build: if the download does not work,
// the server tries again at startup, and the word list protects the chat in the meantime.
import { TOXICITY_MODEL, TOXICITY_OPTIONS, modelCacheDir } from "../src/server/ai/modelConfig";

async function main() {
  try {
    const { pipeline, env } = await import("@huggingface/transformers");
    env.cacheDir = modelCacheDir();
    await pipeline("text-classification", TOXICITY_MODEL, { ...TOXICITY_OPTIONS });
    console.log(`Toxicity model ready in ${modelCacheDir()}`);
  } catch (err) {
    console.warn("Could not download the toxicity model (the server will retry at startup):", (err as Error).message);
  }
}

void main();
