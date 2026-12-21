import { ApiError, handle, json } from "@/server/http";
import { findMatchOr404 } from "@/server/matches/lookup";
import { ballsSince, toApiBall } from "@/server/matches/repo";

// Every ball AFTER `since`, oldest first. A phone that missed some balls asks with its last seq.
export function GET(req: Request, ctx: RouteContext<"/api/matches/[id]/balls">) {
  return handle(async () => {
    const match = await findMatchOr404((await ctx.params).id);

    const raw = new URL(req.url).searchParams.get("since");
    const since = raw === null || raw === "" ? 0 : Number(raw);
    if (!Number.isInteger(since) || since < 0) {
      throw new ApiError(400, "since must be a whole number, 0 or more");
    }

    const balls = await ballsSince(match.id, since);
    return json({ balls: balls.map((b) => toApiBall(match.id, b)) });
  });
}
