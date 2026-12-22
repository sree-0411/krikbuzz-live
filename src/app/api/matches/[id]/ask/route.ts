import { ApiError, handle, json, readJson } from "@/server/http";
import { findMatchOr404 } from "@/server/matches/lookup";
import { askTheMatch } from "@/server/ai/ask";
import { createSlidingWindowLimiter, type RateLimiter } from "@/server/chat/rateLimit";

const MAX_LENGTH = 300;

// Questions are cheap (they come from our own database) but may use a model to understand a rephrased question,
// so each caller gets 20 per minute. Kept on globalThis like the chat limiter.
const g = globalThis as unknown as { __krikbuzzAskLimiter?: RateLimiter };
const limiter = () => (g.__krikbuzzAskLimiter ??= createSlidingWindowLimiter(20, 60_000));

// Ask in plain words: { "question": "Who is the top scorer?" } -> { "answer": "...", "intent": "top_scorer", "answered": true }.
// Open to everyone. A question the data cannot answer still gets a normal 200 with an honest "I don't have that".
export function POST(req: Request, ctx: RouteContext<"/api/matches/[id]/ask">) {
  return handle(async () => {
    const who = req.headers.get("x-forwarded-for")?.split(",")[0].trim() || "local";
    const limit = await limiter().take(who);
    if (!limit.ok) {
      const seconds = Math.max(1, Math.ceil(limit.retryAfterMs / 1000));
      throw new ApiError(429, `Too many questions. Try again in ${seconds} second${seconds === 1 ? "" : "s"}.`, { "Retry-After": String(seconds) });
    }

    const match = await findMatchOr404((await ctx.params).id);
    const body = await readJson(req);
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (!question) throw new ApiError(400, "question is required");
    if (question.length > MAX_LENGTH) throw new ApiError(400, `Questions can be at most ${MAX_LENGTH} characters`);

    return json(await askTheMatch(match, question));
  });
}
