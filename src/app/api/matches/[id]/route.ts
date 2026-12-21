import { handle, json } from "@/server/http";
import { findMatchOr404 } from "@/server/matches/lookup";
import { lastSeq, recentBalls, toApiBall } from "@/server/matches/repo";
import { computeScoreboard } from "@/lib/cricket/scoreboard";

// Everything a phone needs to draw the match centre the first time:
// the scoreboard, the latest balls (recent innings) and the last sequence number.
export function GET(_req: Request, ctx: RouteContext<"/api/matches/[id]">) {
  return handle(async () => {
    const match = await findMatchOr404((await ctx.params).id);
    const balls = await recentBalls(match.id);
    return json({
      match: { id: match.id, teamA: match.teamA, teamB: match.teamB, status: match.status, oversLimit: match.oversLimit },
      scoreboard: computeScoreboard(match, balls),
      balls: balls.map((b) => toApiBall(match.id, b)),
      lastSeq: await lastSeq(match.id),
    });
  });
}
