import { ApiError, handle, json, readJson } from "@/server/http";
import { requireUser } from "@/server/auth/guard";
import { findMatchOr404 } from "@/server/matches/lookup";
import { pushKeys } from "@/server/push/config";
import { isAllowedPushEndpoint, isPushKey } from "@/server/push/endpoint";
import { isSubscribed, MAX_DEVICES_PER_USER, removeSubscription, saveSubscription } from "@/server/push/repo";

// Wicket alerts for one match.
//   POST   { subscription: { endpoint, keys: { p256dh, auth } } }  turn alerts on for this browser
//   DELETE { endpoint }                                            turn them off
//   GET    ?endpoint=...                                           { following: true | false }
export function POST(req: Request, ctx: RouteContext<"/api/matches/[id]/push">) {
  return handle(async () => {
    const user = await requireUser(req);
    const match = await findMatchOr404((await ctx.params).id);
    if (!pushKeys()) throw new ApiError(503, "Wicket alerts are not set up on this server");
    const body = await readJson(req);
    const sub = body.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined;
    if (!sub || typeof sub !== "object") throw new ApiError(400, "subscription is required");
    if (!isAllowedPushEndpoint(sub.endpoint)) throw new ApiError(400, "This browser's push address is not supported");
    if (!isPushKey(sub.keys?.p256dh) || !isPushKey(sub.keys?.auth)) throw new ApiError(400, "subscription keys are missing");
    const saved = await saveSubscription(user.id, match.id, {
      endpoint: sub.endpoint,
      p256dh: sub.keys.p256dh,
      auth: sub.keys.auth,
    });
    if (!saved) throw new ApiError(429, `Wicket alerts are on for ${MAX_DEVICES_PER_USER} devices already`);
    return json({ following: true }, 201);
  });
}

export function DELETE(req: Request, ctx: RouteContext<"/api/matches/[id]/push">) {
  return handle(async () => {
    const user = await requireUser(req);
    const match = await findMatchOr404((await ctx.params).id);
    const { endpoint } = await readJson(req);
    if (typeof endpoint !== "string" || endpoint === "") throw new ApiError(400, "endpoint is required");
    await removeSubscription(user.id, match.id, endpoint);
    return json({ following: false });
  });
}

export function GET(req: Request, ctx: RouteContext<"/api/matches/[id]/push">) {
  return handle(async () => {
    const user = await requireUser(req);
    const match = await findMatchOr404((await ctx.params).id);
    const endpoint = new URL(req.url).searchParams.get("endpoint");
    if (!endpoint) throw new ApiError(400, "endpoint is required");
    return json({ following: await isSubscribed(user.id, match.id, endpoint) });
  });
}
