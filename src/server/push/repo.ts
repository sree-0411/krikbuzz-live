import { getPool } from "../db/pool";

export interface PushSubscriptionRow {
  endpoint: string;
  p256dh: string;
  auth: string;
}

// The most browsers one account can sign up for alerts (per match), so nobody can fill the table.
export const MAX_DEVICES_PER_USER = 10;

// Saves (or refreshes) one browser's request for wicket alerts in a match.
// Returns false if the account already has too many browsers signed up for this match.
export async function saveSubscription(
  userId: string,
  matchId: string,
  sub: PushSubscriptionRow,
): Promise<boolean> {
  const { rows } = await getPool().query<{ n: string }>(
    `SELECT count(*) AS n FROM push_subscriptions WHERE user_id = $1 AND match_id = $2 AND endpoint <> $3`,
    [userId, matchId, sub.endpoint],
  );
  if (Number(rows[0].n) >= MAX_DEVICES_PER_USER) return false;
  await getPool().query(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, match_id, user_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint, match_id)
     DO UPDATE SET p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, user_id = EXCLUDED.user_id`,
    [sub.endpoint, sub.p256dh, sub.auth, matchId, userId],
  );
  return true;
}

// A fan turning alerts off for one match (only their own sign-up can be removed).
export async function removeSubscription(userId: string, matchId: string, endpoint: string): Promise<void> {
  await getPool().query(`DELETE FROM push_subscriptions WHERE user_id = $1 AND match_id = $2 AND endpoint = $3`, [
    userId,
    matchId,
    endpoint,
  ]);
}

// The push service said this browser is gone (unsubscribed, uninstalled): forget it everywhere.
export async function forgetEndpoint(endpoint: string): Promise<void> {
  await getPool().query(`DELETE FROM push_subscriptions WHERE endpoint = $1`, [endpoint]);
}

export async function subscriptionsFor(matchId: string): Promise<PushSubscriptionRow[]> {
  const { rows } = await getPool().query<PushSubscriptionRow>(
    `SELECT endpoint, p256dh, auth FROM push_subscriptions WHERE match_id = $1`,
    [matchId],
  );
  return rows;
}

export async function isSubscribed(userId: string, matchId: string, endpoint: string): Promise<boolean> {
  const { rowCount } = await getPool().query(
    `SELECT 1 FROM push_subscriptions WHERE user_id = $1 AND match_id = $2 AND endpoint = $3`,
    [userId, matchId, endpoint],
  );
  return (rowCount ?? 0) > 0;
}
