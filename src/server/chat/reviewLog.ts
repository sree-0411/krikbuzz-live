import { getPool } from "../db/pool";

// Writes down what the language model decided about a message the toxicity model was unsure of.
// A model score from LEAN_BAR up "leans abuse"; when the language model decides the other way the row is
// marked as a disagreement. Never waits and never throws: logging must not slow down or break the chat.
const LEAN_BAR = 0.65;

export interface Review {
  matchId?: string;
  userId?: string;
  text: string;
  modelScore: number;
  aiLabel: "abuse" | "allow";
  aiTarget?: string;
  source: "live" | "recheck";
}

const pending = new Set<Promise<unknown>>();

export function logReview(r: Review): void {
  const disagrees = (r.modelScore >= LEAN_BAR) !== (r.aiLabel === "abuse");
  const p = getPool()
    .query(
      `INSERT INTO moderation_reviews (match_id, user_id, text, model_score, ai_label, ai_target, source, disagrees)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [r.matchId ?? null, r.userId ?? null, r.text, r.modelScore, r.aiLabel, r.aiTarget ?? null, r.source, disagrees],
    )
    .catch((err) => console.error("[moderation] could not log a review:", (err as Error).message))
    .finally(() => pending.delete(p));
  pending.add(p);
}

// For tests: wait until every review has been written.
export async function flushReviews(): Promise<void> {
  await Promise.all([...pending]);
}
