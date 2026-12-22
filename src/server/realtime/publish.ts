import type { Ball } from "@/lib/cricket/types";

// A tiny doorway between "a ball was bowled" and "tell every fan".
//
// The ball can be bowled from two places (the 3-second timer, and the admin simulate button),
// and Next.js loads those in separate bundles. So the hub parks its sender on `globalThis`,
// which every part of the process shares. If no hub is running (for example in some tests),
// publishing does nothing.
type Publisher = (matchId: string, ball: Ball) => void;

const g = globalThis as unknown as { __krikbuzzPublishBall?: Publisher };

export function setBallPublisher(fn: Publisher | undefined): void {
  g.__krikbuzzPublishBall = fn;
}

export function publishBall(matchId: string, ball: Ball): void {
  g.__krikbuzzPublishBall?.(matchId, ball);
}

// Same idea for everything that is not a ball (chat messages, leaderboard updates):
// one JSON message sent to every fan watching the match.
type EventPublisher = (matchId: string, event: object) => void;

const ge = globalThis as unknown as { __krikbuzzPublishEvent?: EventPublisher };

export function setEventPublisher(fn: EventPublisher | undefined): void {
  ge.__krikbuzzPublishEvent = fn;
}

export function publishEvent(matchId: string, event: object): void {
  ge.__krikbuzzPublishEvent?.(matchId, event);
}
