import path from "node:path";

// Which toxicity model we use and where its files are kept. Shared by the loader that runs inside
// the server and by the download step that runs at build time, so both look in the same place.
// A small model on purpose (about 23 MB, about 150 MB of memory, a message in a few milliseconds).
export const TOXICITY_MODEL = "minuva/MiniLMv2-toxic-jigsaw-onnx";

export const TOXICITY_OPTIONS = {
  subfolder: "",
  model_file_name: "model_optimized_quantized",
  dtype: "fp32",
} as const;

export function modelCacheDir(): string {
  return process.env.MODEL_CACHE_DIR || path.join(process.cwd(), ".models");
}
