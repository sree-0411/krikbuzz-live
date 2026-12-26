import { sendNotification } from "web-push";
import { currentInnings } from "@/lib/cricket/state";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import { pushKeys, type PushKeys } from "./config";
import { forgetEndpoint, subscriptionsFor, type PushSubscriptionRow } from "./repo";

export interface WicketAlert {
  title: string;
  body: string;
  url: string;
  tag: string;
}

// Sends one encrypted message to one browser. Swapped for a fake in the tests.
export type PushSender = (sub: PushSubscriptionRow, payload: string, keys: PushKeys, topic: string) => Promise<void>;

const realSender: PushSender = async (sub, payload, keys, topic) => {
  await sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
    vapidDetails: { subject: keys.subject, publicKey: keys.publicKey, privateKey: keys.privateKey },
    TTL: 60, // a wicket is old news after a minute: the push service drops it instead of delivering it late
    urgency: "high",
    topic, // a newer wicket replaces an undelivered older one for the same match
    timeout: 10_000,
  });
};

let sender: PushSender = realSender;
export function setPushSender(fn: PushSender | null) {
  sender = fn ?? realSender;
}

const SEND_AT_ONCE = 20; // how many browsers we send to in parallel

// The notification for a wicket, e.g. "WICKET! India 87/3" / "OUT! Kohli is bowled by Starc. (12.4 ov)"
export function wicketAlert(match: MatchInfo, ballsSoFar: Ball[], ball: Ball): WicketAlert {
  const now = currentInnings(match, ballsSoFar);
  const line = ball.commentary?.trim() || `${ball.batsman} is out.`;
  return {
    title: `WICKET! ${now.battingTeam} ${now.runs}/${now.wickets}`,
    body: `${line} (${ball.over}.${ball.ballInOver} ov)`,
    url: `/match/${encodeURIComponent(match.id)}`,
    tag: `wicket-${match.id}`,
  };
}

// Tells every browser that asked for wicket alerts in this match. Runs in the background after the
// ball is saved and announced, never throws, and never slows the live feed.
export async function notifyWicket(match: MatchInfo, ballsSoFar: Ball[], ball: Ball): Promise<number> {
  if (!ball.isWicket) return 0;
  const keys = pushKeys();
  if (!keys) return 0;
  try {
    const subs = await subscriptionsFor(match.id);
    if (subs.length === 0) return 0;
    const payload = JSON.stringify(wicketAlert(match, ballsSoFar, ball));
    const topic = `wicket-${match.id}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 32);
    let sent = 0;
    for (let i = 0; i < subs.length; i += SEND_AT_ONCE) {
      await Promise.all(
        subs.slice(i, i + SEND_AT_ONCE).map(async (sub) => {
          try {
            await sender(sub, payload, keys, topic);
            sent++;
          } catch (err) {
            const status = (err as { statusCode?: number }).statusCode;
            // 404/410: that browser unsubscribed or no longer exists, so stop sending to it
            if (status === 404 || status === 410) await forgetEndpoint(sub.endpoint).catch(() => {});
            else console.error(`[push] wicket alert failed (${status ?? "network"})`);
          }
        }),
      );
    }
    return sent;
  } catch (err) {
    console.error("[push] wicket alerts failed:", err);
    return 0;
  }
}
