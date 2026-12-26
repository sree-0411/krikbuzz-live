import { askLlmDetailed } from "./llm";

// The language model's part of moderation: it decides the messages the toxicity model was unsure about.
//  - It sees a little context (the last chat messages), so it can tell anger at a shot from an attack on a person.
//  - It must answer in strict JSON, which is checked; anything else counts as no answer.
//  - Calls are batched under pressure: while calls are already in flight, new messages wait and go
//    together in ONE request (up to 20). In a calm chat a message is sent at once, alone.
//  - Every message gets an answer within AI_DECISION_MS, possibly "unavailable", so a fan never waits longer.

export interface ModerationItem {
  text: string;
  recentChat: string[]; // the last messages in the match, oldest first (context only)
}
export interface AiVerdict {
  label: "abuse" | "allow";
  target: "play" | "person" | "group" | "none";
}
export type AiOutcome = AiVerdict | { unavailable: "no-key" | "busy" | "failed" | "timeout" };

export const AI_DECISION_MS = 1200;
export const MAX_BATCH = 20;
const MAX_IN_FLIGHT = 2;
const CONTEXT_MESSAGES = 2;
const CONTEXT_CHARS = 200;

const SYSTEM = [
  "You moderate a live cricket fan chat. Decide for each message whether it is abuse.",
  "abuse: insults or attacks a person (a fan, player or umpire); wishes harm, injury, illness or death on someone;",
  "threatens; harasses; uses slurs; or attacks a group (nationality, religion, caste, gender and so on).",
  "allow: everything else, including strong anger or criticism about the play, a shot, a team, the umpiring or a decision",
  '("worst captaincy ever", "he should be banned", "the umpire is blind"), disliking or even hating a player as a fan',
  '("I hate this guy", "he should never play again", "drop him for life"), and cricket slang ("killed it", "murdered the bowling").',
  "Harsh words about how someone plays are allowed; words that attack the person themselves are abuse.",
  "recent_chat is context only: judge only the text of each message.",
  'Reply with JSON only: {"results":[{"id":<id>,"label":"abuse" or "allow","target":"play","person","group" or "none"}]}',
].join(" ");

const LABELS = new Set(["abuse", "allow"]);
const TARGETS = new Set(["play", "person", "group", "none"]);

// Reads the model's reply. Anything that is not the agreed JSON is ignored (counts as no answer).
export function parseVerdicts(reply: string, count: number): (AiVerdict | null)[] {
  const out: (AiVerdict | null)[] = Array.from({ length: count }, () => null);
  let data: unknown;
  try {
    data = JSON.parse(reply);
  } catch {
    const inner = reply.match(/\{[\s\S]*\}/); // some models wrap JSON in prose or code fences
    if (!inner) return out;
    try {
      data = JSON.parse(inner[0]);
    } catch {
      return out;
    }
  }
  const results = (data as { results?: unknown })?.results;
  if (!Array.isArray(results)) return out;
  for (const r of results as { id?: unknown; label?: unknown; target?: unknown }[]) {
    const id = Number(r?.id);
    if (!Number.isInteger(id) || id < 1 || id > count || typeof r.label !== "string" || !LABELS.has(r.label)) continue;
    const target = typeof r.target === "string" && TARGETS.has(r.target) ? r.target : "none";
    out[id - 1] = { label: r.label as AiVerdict["label"], target: target as AiVerdict["target"] };
  }
  return out;
}

// Asks the model about several messages in one request. Used by the live path (through the batcher below)
// and by the background re-check. Never throws.
export async function classifyBatch(
  items: ModerationItem[],
  opts: { purpose: "moderation" | "background"; timeoutMs: number },
): Promise<{ verdicts: (AiVerdict | null)[]; reason?: "no-key" | "busy" | "failed" }> {
  const messages = items.map((item, i) => ({
    id: i + 1,
    text: item.text,
    recent_chat: item.recentChat.slice(-CONTEXT_MESSAGES).map((t) => t.slice(0, CONTEXT_CHARS)),
  }));
  const result = await askLlmDetailed({
    system: SYSTEM,
    prompt: JSON.stringify({ messages }),
    maxTokens: 40 + 50 * items.length, // room for each verdict; some models write roomy JSON
    timeoutMs: opts.timeoutMs,
    purpose: opts.purpose,
    task: "moderation", // moderation's own model (and its own quota), even for background re-checks
    temperature: 0,
    json: true,
  });
  if (!result.ok) return { verdicts: items.map(() => null), reason: result.reason };
  return { verdicts: parseVerdicts(result.text, items.length) };
}

interface Waiting {
  item: ModerationItem;
  resolve: (outcome: AiOutcome) => void;
  done: boolean;
}

const g = globalThis as unknown as { __krikbuzzAiBatcher?: { queue: Waiting[]; inFlight: number; requests: number } };
const batcher = () => (g.__krikbuzzAiBatcher ??= { queue: [], inFlight: 0, requests: 0 });

// For tests: how many requests the batcher has sent, and a clean start.
export const aiRequestsSent = () => batcher().requests;
export function resetAiBatcher(): void {
  g.__krikbuzzAiBatcher = undefined;
}

function pump(): void {
  const b = batcher();
  while (b.inFlight < MAX_IN_FLIGHT) {
    b.queue = b.queue.filter((w) => !w.done); // drop the ones that already gave up waiting
    if (b.queue.length === 0) return;
    const batch = b.queue.splice(0, MAX_BATCH);
    b.inFlight++;
    b.requests++;
    void classifyBatch(
      batch.map((w) => w.item),
      { purpose: "moderation", timeoutMs: AI_DECISION_MS },
    )
      .then(({ verdicts, reason }) => {
        batch.forEach((w, i) => finish(w, verdicts[i] ?? { unavailable: reason ?? "failed" }));
      })
      .finally(() => {
        b.inFlight--;
        pump();
      });
  }
}

function finish(w: Waiting, outcome: AiOutcome): void {
  if (w.done) return;
  w.done = true;
  w.resolve(outcome);
}

// The live path: asks about one message, answering within `timeoutMs` no matter what.
export function judgeWithAi(item: ModerationItem, timeoutMs = AI_DECISION_MS): Promise<AiOutcome> {
  return new Promise((resolve) => {
    const w: Waiting = { item, resolve, done: false };
    setTimeout(() => finish(w, { unavailable: "timeout" }), timeoutMs).unref?.();
    batcher().queue.push(w);
    pump();
  });
}
