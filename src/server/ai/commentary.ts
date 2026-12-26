import { isNotable } from "@/lib/commentary";
import type { Ball } from "@/lib/cricket/types";
import type { CommentaryEvent } from "@/lib/events";
import { getPool } from "../db/pool";
import { publishEvent, watchers } from "../realtime/publish";
import { askLlm } from "./llm";

// The AI's nicer line for a notable ball. It only ever sees the facts of that one ball, and its
// answer is thrown away unless it passes the checks below, so it cannot invent a score or contradict the ball.
const SYSTEM =
  "You are a lively cricket radio commentator. Write ONE short line of at most 12 words about the single delivery described. " +
  "Use only the facts given. Do not mention scores, totals, records, other players, or any number. No quotes, no hashtags, no emojis.";

function factsOf(b: Ball): string {
  const outcome = b.isWicket
    ? `WICKET (${b.wicketKind ?? "out"})`
    : b.extraType
      ? `${b.extraType.toUpperCase()}${b.runs > 0 ? ` plus ${b.runs} off the bat` : ""}`
      : b.runs === 0
        ? "no run"
        : b.runs === 4
          ? "FOUR"
          : b.runs === 6
            ? "SIX"
            : `${b.runs} run${b.runs === 1 ? "" : "s"}`;
  return `Bowler: ${b.bowler}. Batter: ${b.batsman}. Outcome: ${outcome}. It is ball ${b.ballInOver} of over ${b.over + 1}.`;
}

export const MAX_LINE_WORDS = 14; // the model is asked for 12; a little slack, then it is refused
export const MAX_LINE_CHARS = 100;

const WICKET_WORDS = /\b(out|wicket|dismissed|bowled|caught|lbw|stumped|run[- ]out|clean[- ]bowled)\b/i;
const FOUR_WORDS = /\b(four|boundary|boundaries)\b/i;
const SIX_WORDS = /\b(six|sixes|maximum)\b/i;

// Is this line safe to show next to this ball? (exported for tests)
export function acceptableLine(raw: string | null, b: Ball): string | null {
  if (!raw) return null;
  const line = raw.replace(/\s+/g, " ").trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
  // Short at any cost: a long line is thrown away (the ball keeps its short built-in line), never shown.
  if (line.length < 5 || line.length > MAX_LINE_CHARS) return null;
  if (line.split(" ").length > MAX_LINE_WORDS) return null;
  if (/[\r\n]/.test(raw.trim())) return null; // one line only

  // no numbers at all: the facts the model got contain none that it needs
  if (/\d/.test(line)) return null;

  // it must not contradict the ball
  if (!b.isWicket && WICKET_WORDS.test(line)) return null;
  if (b.isWicket && !WICKET_WORDS.test(line)) return null;
  if (b.runs !== 4 && FOUR_WORDS.test(line)) return null;
  if (b.runs !== 6 && SIX_WORDS.test(line)) return null;
  if (b.runs === 6 && !SIX_WORDS.test(line) && !/\b(over|ropes|stands|roof|park)\b/i.test(line)) return null;
  if (b.runs === 4 && !FOUR_WORDS.test(line) && !/\b(gap|rope|ropes|fence|cover|drive|pulled|cut)\b/i.test(line)) return null;

  return line;
}

const inFlight = new Set<Promise<unknown>>();

// Starts the nicer line in the background. The caller does NOT wait for it:
// the ball is already saved, announced and carrying its built-in line.
export function enrichCommentary(matchId: string, ball: Ball): void {
  if (!isNotable(ball)) return;
  // Nobody has this match open: keep the free AI quota for when someone does. (null: no hub here, e.g. tests)
  if (watchers(matchId) === 0) return;
  const job = (async () => {
    const line = acceptableLine(await askLlm({ system: SYSTEM, prompt: factsOf(ball), maxTokens: 40, timeoutMs: 3500, task: "writing" }), ball);
    if (!line || line === ball.commentary) return;
    await getPool().query("UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2", [matchId, ball.seq, line]);
    const event: CommentaryEvent = { type: "commentary", matchId, seq: ball.seq, commentary: line };
    publishEvent(matchId, event);
  })()
    .catch((err) => console.error("[commentary] could not improve a line:", err))
    .finally(() => inFlight.delete(job));
  inFlight.add(job);
}

// For tests: wait until every background line has finished.
export async function flushCommentary(): Promise<void> {
  while (inFlight.size > 0) await Promise.allSettled([...inFlight]);
}
