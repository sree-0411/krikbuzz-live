import { currentInnings, nextInningsState } from "@/lib/cricket/state";
import type { Ball } from "@/lib/cricket/types";
import { getMatch, insertBall, recentBalls, setMatchStatus, trimOldGames } from "../matches/repo";
import { generateBall, type Rng } from "./generate";
import { publishBall } from "../realtime/publish";
import { afterBallSaved } from "../predictions/service";
import { templateCommentary } from "@/lib/commentary";
import { enrichCommentary } from "../ai/commentary";
import { notifyWicket } from "../push/wicket";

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
  // Every ball is saved WITH its built-in commentary line (made from the ball itself, instantly),
  // so the live feed never waits for an AI and no ball is ever without a line.
  const raw = generateBall(state, rng);
  const ball = await insertBall(matchId, { ...raw, commentary: templateCommentary(raw) });
  // Saved first, then announced: a fan can never be told about a ball that is not stored.
  if (ball) {
    publishBall(matchId, ball);
    // The first ball of a new game in a looping match: the game before last is no longer needed.
    const newGame = ball.innings % 2 === 1 && !balls.some((b) => b.innings === ball.innings);
    if (match.looping && newGame && ball.innings >= 5) {
      await trimOldGames(matchId).catch((err) => console.error("[simulator] trimming old games failed:", err));
    }
    if (ball.isWicket) void notifyWicket(match, [...balls, ball], ball); // background: phones that asked for wicket alerts
    enrichCommentary(matchId, ball); // background: a nicer AI line for notable balls, if a key is configured
    // Then, if an over just ended, score the fans' predictions (this never blocks or breaks the feed).
    await afterBallSaved(match, state, ball);
  }
  return ball;
}
