// What the chat remembers about fans for a short while, in this server's memory:
//   - strikes: each blocked message is a strike. 5 strikes in 10 minutes mute a fan for 60 seconds,
//     and a fan with any recent strike gets no benefit of the doubt on borderline messages
//   - AI allowance: at most one language-model check per fan every 30 seconds, so one person
//     cannot spend everyone's free quota
//   - each fan's last few messages (to catch abuse split across messages: "f" / "u" / "ck")
//   - each match's last few messages (context for the language model)
// Like the rate limiter, this would move to a shared store (Redis) when the app runs on several servers.

export const STRIKE_WINDOW_MS = 10 * 60_000;
export const STRIKES_TO_MUTE = 5;
export const MUTE_MS = 60_000;
export const AI_CHECK_EVERY_MS = 30_000;
export const BURST_WINDOW_MS = 10_000;
const KEEP_PER_FAN = 3;
const KEEP_PER_MATCH = 3;

interface Fan {
  strikes: number[];
  mutedUntil: number;
  lastAiCheck: number;
  recent: { text: string; at: number }[];
}

export interface ChatMemory {
  addStrike(userId: string): { mutedForMs: number };
  mutedForMs(userId: string): number;
  hasRecentStrike(userId: string): boolean;
  takeAiCheck(userId: string): boolean;
  rememberMessage(userId: string, matchId: string, text: string): void;
  recentFromFan(userId: string): string[]; // within the burst window, oldest first
  recentInMatch(matchId: string): string[]; // oldest first
}

export function createChatMemory(now: () => number = Date.now): ChatMemory {
  const fans = new Map<string, Fan>();
  const matches = new Map<string, string[]>();
  let lastSweep = now();

  function fan(userId: string): Fan {
    const t = now();
    // forget fans with nothing worth remembering, so the map cannot grow forever
    if (t - lastSweep > 60_000) {
      lastSweep = t;
      for (const [id, f] of fans) {
        const idle =
          f.mutedUntil <= t &&
          f.lastAiCheck <= t - AI_CHECK_EVERY_MS &&
          f.strikes.every((s) => s <= t - STRIKE_WINDOW_MS) &&
          f.recent.every((m) => m.at <= t - BURST_WINDOW_MS);
        if (idle) fans.delete(id);
      }
    }
    let f = fans.get(userId);
    if (!f) fans.set(userId, (f = { strikes: [], mutedUntil: 0, lastAiCheck: 0, recent: [] }));
    return f;
  }

  return {
    addStrike(userId) {
      const t = now();
      const f = fan(userId);
      f.strikes = [...f.strikes.filter((s) => s > t - STRIKE_WINDOW_MS), t];
      if (f.strikes.length >= STRIKES_TO_MUTE) {
        f.mutedUntil = t + MUTE_MS;
        f.strikes = [];
      }
      return { mutedForMs: Math.max(0, f.mutedUntil - t) };
    },
    mutedForMs(userId) {
      return Math.max(0, (fans.get(userId)?.mutedUntil ?? 0) - now());
    },
    hasRecentStrike(userId) {
      const t = now();
      const f = fans.get(userId);
      return !!f && (f.strikes.some((s) => s > t - STRIKE_WINDOW_MS) || f.mutedUntil > t);
    },
    takeAiCheck(userId) {
      const t = now();
      const f = fan(userId);
      if (t - f.lastAiCheck < AI_CHECK_EVERY_MS) return false;
      f.lastAiCheck = t;
      return true;
    },
    rememberMessage(userId, matchId, text) {
      const t = now();
      const f = fan(userId);
      f.recent = [...f.recent.filter((m) => m.at > t - BURST_WINDOW_MS), { text, at: t }].slice(-KEEP_PER_FAN);
      matches.set(matchId, [...(matches.get(matchId) ?? []), text].slice(-KEEP_PER_MATCH));
    },
    recentFromFan(userId) {
      const t = now();
      return (fans.get(userId)?.recent ?? []).filter((m) => m.at > t - BURST_WINDOW_MS).map((m) => m.text);
    },
    recentInMatch(matchId) {
      return matches.get(matchId) ?? [];
    },
  };
}

const g = globalThis as unknown as { __krikbuzzChatMemory?: ChatMemory };
export function chatMemory(): ChatMemory {
  return (g.__krikbuzzChatMemory ??= createChatMemory());
}
// For tests.
export function resetChatMemory(): void {
  g.__krikbuzzChatMemory = undefined;
}
