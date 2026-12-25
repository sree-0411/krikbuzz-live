import type { ChatDeletedEvent } from "@/lib/events";
import { classifyBatch, MAX_BATCH } from "../ai/llmModeration";
import { publishEvent } from "../realtime/publish";
import { chatMemory } from "./memory";
import { deleteMessage } from "./repo";
import { logReview } from "./reviewLog";

// Messages the toxicity model was unsure about, allowed only because no language model answered in time
// (out of budget, or too slow). They are checked again in the background, in batches, using the budget
// left over from live moderation. One that turns out abusive is deleted, every fan's screen is told to
// remove it ("chat_deleted"), and the sender gets a strike. After GIVE_UP_MS we stop trying.

export interface RecheckJob {
  messageId: number;
  matchId: string;
  userId: string;
  text: string;
  score: number;
  recentChat: string[];
}

export const RECHECK_EVERY_MS = 5000;
export const GIVE_UP_MS = 2 * 60_000;
const MAX_QUEUE = 500;
const BACKGROUND_TIMEOUT_MS = 4000;

type Queued = RecheckJob & { queuedAt: number };
const g = globalThis as unknown as { __krikbuzzRecheck?: { queue: Queued[]; timer?: ReturnType<typeof setInterval>; running: boolean } };
const state = () => (g.__krikbuzzRecheck ??= { queue: [], running: false });

export function queueRecheck(job: RecheckJob): void {
  const s = state();
  if (s.queue.length >= MAX_QUEUE) s.queue.shift(); // keep memory bounded: drop the oldest
  s.queue.push({ ...job, queuedAt: Date.now() });
  if (!s.timer) {
    s.timer = setInterval(() => void recheckNow(), RECHECK_EVERY_MS);
    s.timer.unref?.();
  }
}

export const recheckQueueSize = () => state().queue.length;

// One round: up to MAX_BATCH waiting messages in one request. Exported so tests can run a round at once.
export async function recheckNow(): Promise<void> {
  const s = state();
  if (s.running) return;
  s.running = true;
  try {
    const now = Date.now();
    s.queue = s.queue.filter((j) => now - j.queuedAt < GIVE_UP_MS);
    if (s.queue.length === 0) {
      clearInterval(s.timer);
      s.timer = undefined;
      return;
    }
    const batch = s.queue.slice(0, MAX_BATCH);
    const { verdicts } = await classifyBatch(
      batch.map((j) => ({ text: j.text, recentChat: j.recentChat })),
      { purpose: "background", timeoutMs: BACKGROUND_TIMEOUT_MS },
    );
    const settled = new Set<Queued>();
    for (const [i, verdict] of verdicts.entries()) {
      if (!verdict) continue; // no answer this round: try again next round
      const job = batch[i];
      settled.add(job);
      logReview({ matchId: job.matchId, userId: job.userId, text: job.text, modelScore: job.score, aiLabel: verdict.label, aiTarget: verdict.target, source: "recheck" });
      if (verdict.label === "abuse") {
        if (await deleteMessage(job.matchId, job.messageId)) {
          const event: ChatDeletedEvent = { type: "chat_deleted", matchId: job.matchId, id: job.messageId };
          publishEvent(job.matchId, event);
        }
        chatMemory().addStrike(job.userId);
      }
    }
    s.queue = s.queue.filter((j) => !settled.has(j));
  } catch (err) {
    console.error("[moderation] background re-check failed:", (err as Error).message);
  } finally {
    s.running = false;
  }
}

// For tests.
export function resetRecheck(): void {
  const s = g.__krikbuzzRecheck;
  if (s?.timer) clearInterval(s.timer);
  g.__krikbuzzRecheck = undefined;
}
