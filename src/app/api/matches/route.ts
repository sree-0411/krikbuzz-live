import { handle, json } from "@/server/http";
import { listMatches, recentBalls } from "@/server/matches/repo";
import { computeScoreboard } from "@/lib/cricket/scoreboard";

// The list of matches, each with a short live score.
export function GET() {
  return handle(async () => {
    const matches = await listMatches();
    const items = await Promise.all(
      matches.map(async (m) => {
        const sb = computeScoreboard(m, await recentBalls(m.id));
        return {
          id: m.id,
          teamA: m.teamA,
          teamB: m.teamB,
          status: m.status,
          score: {
            innings: sb.innings,
            battingTeam: sb.battingTeam,
            runs: sb.runs,
            wickets: sb.wickets,
            overs: sb.overs,
          },
        };
      }),
    );
    return json({ matches: items });
  });
}
