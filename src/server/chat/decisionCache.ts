// Remembers recent moderation decisions by message text for a minute. During a big moment hundreds of
// fans type the same thing ("OUT!!!", or the same insult), and a repeat then costs no model or AI call.
// Only decisions that do not depend on who sent the message are stored (never the stricter rules used
// for fans with strikes or when the AI is out of budget).

export type CachedDecision = { allowed: true } | { allowed: false; layer: string };

const TTL_MS = 60_000;
const MAX_ENTRIES = 5000;

// "OUT!!!", "out" and "  Out ! " are the same message for this purpose.
export const cacheKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export interface DecisionCache {
  get(text: string): CachedDecision | undefined;
  set(text: string, decision: CachedDecision): void;
}

export function createDecisionCache(now: () => number = Date.now): DecisionCache {
  const entries = new Map<string, { decision: CachedDecision; until: number }>();
  return {
    get(text) {
      const key = cacheKey(text);
      const e = entries.get(key);
      if (!e) return undefined;
      if (e.until <= now()) {
        entries.delete(key);
        return undefined;
      }
      return e.decision;
    },
    set(text, decision) {
      const key = cacheKey(text);
      if (!key) return;
      entries.delete(key);
      entries.set(key, { decision, until: now() + TTL_MS });
      // a Map keeps insertion order, so the first entries are the oldest
      while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value!);
    },
  };
}

const g = globalThis as unknown as { __krikbuzzDecisionCache?: DecisionCache };
export function decisionCache(): DecisionCache {
  return (g.__krikbuzzDecisionCache ??= createDecisionCache());
}
export function resetDecisionCache(): void {
  g.__krikbuzzDecisionCache = undefined;
}
