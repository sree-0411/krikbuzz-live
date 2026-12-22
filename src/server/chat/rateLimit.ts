// "At most N things per window" for one key (here: one fan).
// Written behind a small interface (and async) so a shared store like Redis can replace the
// in-memory version later, when the app runs on several servers, without touching the callers.
export interface RateLimiter {
  take(key: string): Promise<{ ok: boolean; retryAfterMs: number }>;
}

// Sliding window: remember when each fan's recent messages were allowed. A new one is refused
// if they already sent `limit` of them within the last `windowMs`.
export function createSlidingWindowLimiter(limit: number, windowMs: number, now: () => number = Date.now): RateLimiter {
  const hits = new Map<string, number[]>();
  let lastSweep = now();

  return {
    async take(key) {
      const t = now();

      // Forget fans who have been quiet, so the map cannot grow forever.
      if (t - lastSweep > windowMs * 6) {
        lastSweep = t;
        for (const [k, times] of hits) if (times[times.length - 1] <= t - windowMs) hits.delete(k);
      }

      const recent = (hits.get(key) ?? []).filter((time) => time > t - windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return { ok: false, retryAfterMs: recent[0] + windowMs - t }; // free again when the oldest one expires
      }
      recent.push(t);
      hits.set(key, recent);
      return { ok: true, retryAfterMs: 0 };
    },
  };
}

export const CHAT_LIMIT = 5;
export const CHAT_WINDOW_MS = 10_000;

// One shared limiter for the whole server process (kept on globalThis so a reload of the route
// code during development does not reset everyone's counters).
const g = globalThis as unknown as { __krikbuzzChatLimiter?: RateLimiter };

export function chatLimiter(): RateLimiter {
  return (g.__krikbuzzChatLimiter ??= createSlidingWindowLimiter(CHAT_LIMIT, CHAT_WINDOW_MS));
}
