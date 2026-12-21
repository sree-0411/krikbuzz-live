import { ApiError, handle, json } from "@/server/http";
import { requireAdmin } from "@/server/auth/guard";
import { findMatchOr404 } from "@/server/matches/lookup";
import { toApiBall } from "@/server/matches/repo";
import { bowlNextBall } from "@/server/simulator/service";

const MAX_BALLS = 60;

// Admin only: bowl some balls right now ({ "balls": 6 }, default 1) instead of waiting for the timer.
export function POST(req: Request, ctx: RouteContext<"/api/matches/[id]/simulate">) {
  return handle(async () => {
    await requireAdmin(req);
    const match = await findMatchOr404((await ctx.params).id);

    let count = 1;
    try {
      const body = await req.json();
      if (body && body.balls !== undefined) count = Number(body.balls);
    } catch {
      // no body is fine: bowl one ball
    }
    if (!Number.isInteger(count) || count < 1 || count > MAX_BALLS) {
      throw new ApiError(400, `balls must be a whole number from 1 to ${MAX_BALLS}`);
    }

    const bowled = [];
    for (let i = 0; i < count; i++) {
      const ball = await bowlNextBall(match.id);
      if (!ball) break;
      bowled.push(toApiBall(match.id, ball));
    }
    return json({ balls: bowled });
  });
}
