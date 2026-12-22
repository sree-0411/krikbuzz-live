import { ApiError, handle, json } from "@/server/http";
import { findMatchOr404 } from "@/server/matches/lookup";
import { summarizeInnings } from "@/server/ai/summary";

// The recap of a finished innings, with three highlights: GET /api/matches/demo/summary?innings=2
// Without ?innings it is the most recent finished innings. The highlights are worked out from the stored balls.
export function GET(req: Request, ctx: RouteContext<"/api/matches/[id]/summary">) {
  return handle(async () => {
    const match = await findMatchOr404((await ctx.params).id);
    const raw = new URL(req.url).searchParams.get("innings");
    let innings: number | undefined;
    if (raw !== null && raw !== "") {
      innings = Number(raw);
      if (!Number.isInteger(innings) || innings < 1) throw new ApiError(400, "innings must be a whole number, 1 or more");
    }
    const outcome = await summarizeInnings(match, innings);
    if (!outcome.ok) throw new ApiError(outcome.status, outcome.error);
    return json({ summary: outcome.summary });
  });
}
