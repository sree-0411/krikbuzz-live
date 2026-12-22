import { currentInnings, nextInningsState } from "@/lib/cricket/state";
import type { Ball } from "@/lib/cricket/types";
import { getMatch, insertBall, recentBalls, setMatchStatus } from "../matches/repo";
import { generateBall, type Rng } from "./generate";
import { publishBall } from "../realtime/publish";
import { afterBallSaved } from "../predictions/service";

// Bowls ONE more ball in a match: works out where the innings stands from the stored balls,
// invents the next delivery, and saves it. Returns the new ball, or null if nothing was bowled.
export async function bowlNextBall(matchId: string, rng: Rng = Math.random): Promise<Ball | null> {
  const match = await getMatch(matchId);
  if (!match || match.status !== "live") return null;

  const balls = await recentBalls(matchId);

  // A normal match stops after the second innings. The demo match carries on with a new game.
  if (!match.looping && balls.length > 0) {
    const current = currentInnings(match, balls);
    if (current.innings >= 2 && current.finished) {
      await setMatchStatus(matchId, "completed");
      return null;
    }
  }

  const state = nextInningsState(match, balls);
  const ball = await insertBall(matchId, generateBall(state, rng));
  // Saved first, then announced: a fan can never be told about a ball that is not stored.
  if (ball) {
    publishBall(matchId, ball);
    // Then, if an over just ended, score the fans' predictions (this never blocks or breaks the feed).
    await afterBallSaved(match, state, ball);
  }
  return ball;
}
