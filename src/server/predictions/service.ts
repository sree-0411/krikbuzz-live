import { applyBall, type InningsState } from "@/lib/cricket/state";
import type { Ball } from "@/lib/cricket/types";
import type { LeaderboardEvent } from "@/lib/events";
import { publishEvent } from "../realtime/publish";
import type { MatchRow } from "../matches/repo";
import { closeUnplayedGuesses, leaderboard, scoreOver } from "./repo";

// Called right after a ball is saved and announced. If that ball finished an over (or the whole
// innings), the waiting guesses are scored and fans get a fresh leaderboard.
// It never throws: a scoring problem must not stop the match.
export async function afterBallSaved(match: MatchRow, stateBefore: InningsState, ball: Ball): Promise<void> {
  try {
    const overDone = ball.isLegal && ball.ballInOver === 6;
    const inningsDone = applyBall(stateBefore, ball, match).finished;
    if (!overDone && !inningsDone) return;

    let changed = await scoreOver(match.id, ball.innings, ball.over);
    if (inningsDone) changed += await closeUnplayedGuesses(match.id, ball.innings);
    if (changed === 0) return;

    const event: LeaderboardEvent = {
      type: "leaderboard",
      matchId: match.id,
      leaderboard: await leaderboard(match.id, 10),
    };
    publishEvent(match.id, event);
  } catch (err) {
    console.error("[predictions] scoring failed:", err);
  }
}
