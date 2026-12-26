import type { Ball } from "@/lib/cricket/types";

// The colour class of a ball's chip (the label inside always says what happened, so colour is never alone).
export function chipClass(b: Pick<Ball, "isWicket" | "runs" | "extraType">): string {
  if (b.isWicket) return "chip-wicket";
  if (b.runs === 6) return "chip-six";
  if (b.runs === 4) return "chip-four";
  if (b.extraType) return "chip-extra";
  return "";
}
