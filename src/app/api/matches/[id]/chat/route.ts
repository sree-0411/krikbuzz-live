import { ApiError, handle, json, readJson } from "@/server/http";
import { requireUser } from "@/server/auth/guard";
import { findMatchOr404 } from "@/server/matches/lookup";
import { chatLimiter } from "@/server/chat/rateLimit";
import { moderate } from "@/server/chat/moderation";
import { insertMessage, recentMessages } from "@/server/chat/repo";
import { publishEvent } from "@/server/realtime/publish";
import type { ChatEvent } from "@/lib/events";

const MAX_LENGTH = 500;

// Send a chat message: { text }. In this order:
//   1. who are you?              (401)
//   2. are you sending too fast? (429, at most 5 messages per 10 seconds per fan)
//   3. is it a proper message?   (400)
//   4. is it abusive?            (422, nothing is saved or shown to anyone)
//   5. save it and push it to everyone watching the match (201)
export function POST(req: Request, ctx: RouteContext<"/api/matches/[id]/chat">) {
  return handle(async () => {
    const user = await requireUser(req);

    const limit = await chatLimiter().take(user.id);
    if (!limit.ok) {
      const seconds = Math.max(1, Math.ceil(limit.retryAfterMs / 1000));
      throw new ApiError(429, `You are sending messages too fast. Try again in ${seconds} second${seconds === 1 ? "" : "s"}.`, {
        "Retry-After": String(seconds),
      });
    }

    const match = await findMatchOr404((await ctx.params).id);
    const body = await readJson(req);
    const text = typeof body.text === "string" ? body.text.trim() : "";
    if (!text) throw new ApiError(400, "text is required");
    if (text.length > MAX_LENGTH) throw new ApiError(400, `Messages can be at most ${MAX_LENGTH} characters`);

    const verdict = await moderate(text);
    if (!verdict.allowed) throw new ApiError(422, verdict.reason);

    const message = await insertMessage(match.id, user.id, text);
    const event: ChatEvent = { type: "chat", ...message };
    publishEvent(match.id, event);
    return json({ message }, 201);
  });
}

// The latest messages (oldest first), so a fan who just opened the page sees the conversation.
export function GET(req: Request, ctx: RouteContext<"/api/matches/[id]/chat">) {
  return handle(async () => {
    const match = await findMatchOr404((await ctx.params).id);
    const raw = new URL(req.url).searchParams.get("limit");
    const limit = raw === null || raw === "" ? 50 : Number(raw);
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
      throw new ApiError(400, "limit must be a whole number from 1 to 200");
    }
    return json({ messages: await recentMessages(match.id, limit) });
  });
}
