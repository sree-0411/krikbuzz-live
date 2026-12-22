import { ApiError, handle, json, readJson } from "@/server/http";
import { requireUser } from "@/server/auth/guard";
import { findMatchOr404 } from "@/server/matches/lookup";
import { recentBalls } from "@/server/matches/repo";
import { insertPrediction, predictionsOf } from "@/server/predictions/repo";
import { BUCKETS, isBucket, whyOverIsClosed } from "@/lib/predictions";

// Guess how many runs the next over will bring: { innings, over, bucket }.
// Overs count from 0, exactly like the balls do. Bucket is "0-5", "6-10" or "11+".
export function POST(req: Request, ctx: RouteContext<"/api/matches/[id]/predictions">) {
  return handle(async () => {
    const user = await requireUser(req);
    const match = await findMatchOr404((await ctx.params).id);
    const body = await readJson(req);

    const { innings, over, bucket } = body;
    if (!Number.isInteger(innings) || (innings as number) < 1) {
      throw new ApiError(400, "innings must be a whole number, 1 or more");
    }
    if (!Number.isInteger(over) || (over as number) < 0) {
      throw new ApiError(400, "over must be a whole number, 0 or more");
    }
    if (!isBucket(bucket)) throw new ApiError(400, `bucket must be one of: ${BUCKETS.join(", ")}`);
    if (match.status !== "live") throw new ApiError(409, "This match is not live, so predictions are closed");

    const closed = whyOverIsClosed(match, await recentBalls(match.id), { innings: innings as number, over: over as number });
    if (closed) throw new ApiError(closed.startsWith("over must") ? 400 : 409, closed);

    const result = await insertPrediction(user.id, match.id, innings as number, over as number, bucket);
    if (!result.ok) {
      throw new ApiError(
        409,
        result.reason === "duplicate"
          ? "You have already predicted this over"
          : "This over has already started, so predictions are locked",
      );
    }
    return json({ prediction: result.prediction }, 201);
  });
}

// The logged-in fan's own guesses in this match, newest first.
export function GET(req: Request, ctx: RouteContext<"/api/matches/[id]/predictions">) {
  return handle(async () => {
    const user = await requireUser(req);
    const match = await findMatchOr404((await ctx.params).id);
    return json({ predictions: await predictionsOf(user.id, match.id) });
  });
}
