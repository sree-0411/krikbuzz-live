import { currentInnings } from "./cricket/state";
import type { Ball, MatchInfo } from "./cricket/types";

// The prediction game's rules. Plain functions, no database, so they are easy to test
// and the phone and the server always agree.

export const BUCKETS = ["0-5", "6-10", "11+"] as const;
export type Bucket = (typeof BUCKETS)[number];

export const POINTS_EXACT = 10;
export const POINTS_NEIGHBOUR = 3;

export function isBucket(value: unknown): value is Bucket {
  return typeof value === "string" && (BUCKETS as readonly string[]).includes(value);
}

// How many runs came in an over (bat runs plus extras) -> which bucket that is.
export function bucketFor(runs: number): Bucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

// 10 for the right bucket, 3 for the bucket right next to it, 0 otherwise.
export function pointsFor(predicted: Bucket, actual: Bucket): number {
  const gap = Math.abs(BUCKETS.indexOf(predicted) - BUCKETS.indexOf(actual));
  if (gap === 0) return POINTS_EXACT;
  if (gap === 1) return POINTS_NEIGHBOUR;
  return 0;
}

export interface OverRef {
  innings: number;
  over: number; // 0-based, like the balls
}

// Why a guess for this over is not allowed, or null if the over is still open.
// `balls` must hold the balls of the current innings (the match snapshot has them).
// An over is open until its first ball is bowled. Only the innings being played, or the one
// that starts right after it finishes, can be guessed.
export function whyOverIsClosed(match: MatchInfo, balls: Ball[], target: OverRef): string | null {
  if (target.over < 0 || target.over >= match.oversLimit) {
    return `over must be a number from 0 to ${match.oversLimit - 1} (overs count from 0)`;
  }
  if (balls.length === 0) {
    return target.innings === 1 ? null : "That innings has not started yet";
  }
  const now = currentInnings(match, balls);
  if (target.innings < now.innings) return "That over has already been bowled";
  if (target.innings > now.innings + 1) return "That innings is too far ahead to predict";
  if (target.innings === now.innings + 1) {
    return now.finished ? null : "That innings has not started yet";
  }
  // the innings being played
  if (now.finished) return "That innings is already finished";
  const lastOver = balls.filter((b) => b.innings === now.innings).reduce((max, b) => Math.max(max, b.over), -1);
  if (target.over <= lastOver) return "This over has already started, so predictions are locked";
  return null;
}

// The very next over a fan can guess, or null if there is nothing open right now
// (for example during the last over of an innings).
export function nextOpenOver(match: MatchInfo, balls: Ball[]): OverRef | null {
  if (balls.length === 0) return { innings: 1, over: 0 };
  const now = currentInnings(match, balls);
  if (now.finished) return { innings: now.innings + 1, over: 0 };
  const lastOver = balls.filter((b) => b.innings === now.innings).reduce((max, b) => Math.max(max, b.over), -1);
  const next = lastOver + 1;
  return next < match.oversLimit ? { innings: now.innings, over: next } : null;
}
