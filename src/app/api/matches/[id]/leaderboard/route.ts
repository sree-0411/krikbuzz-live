import { ApiError, handle, json } from "@/server/http";
import { findMatchOr404 } from "@/server/matches/lookup";
import { leaderboard } from "@/server/predictions/repo";

// Fans ranked by prediction points. Public: it shows names and points only.
export function GET(req: Request, ctx: RouteContext<"/api/matches/[id]/leaderboard">) {
  return handle(async () => {
    const match = await findMatchOr404((await ctx.params).id);
    const raw = new URL(req.url).searchParams.get("limit");
    const limit = raw === null || raw === "" ? 50 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ApiError(400, "limit must be a whole number from 1 to 200");
    }
    return json({ leaderboard: await leaderboard(match.id, limit) });
  });
}
