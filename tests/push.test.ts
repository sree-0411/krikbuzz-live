import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db/pool";
import { GET as getKey } from "@/app/api/push/key/route";
import { DELETE as unfollow, GET as following, POST as follow } from "@/app/api/matches/[id]/push/route";
import { isAllowedPushEndpoint } from "@/server/push/endpoint";
import { MAX_DEVICES_PER_USER, subscriptionsFor } from "@/server/push/repo";
import { notifyWicket, setPushSender, wicketAlert, type PushSender } from "@/server/push/wicket";
import { getMatch } from "@/server/matches/repo";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import { createMatch, ctx, get, makeFan, post, resetMatches, resetUsers } from "./helpers";

const KEYS = { VAPID_PUBLIC_KEY: "BPubKeyForTests", VAPID_PRIVATE_KEY: "privKeyForTests", VAPID_SUBJECT: "mailto:t@example.com" };
const setKeys = (on: boolean) => {
  for (const [k, v] of Object.entries(KEYS)) {
    if (on) process.env[k] = v;
    else delete process.env[k];
  }
};

const FCM = "https://fcm.googleapis.com/fcm/send/abc123";
const sub = (endpoint = FCM) => ({ endpoint, keys: { p256dh: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", auth: "tBHItJI5svbpez7KI4CCXg" } });
const del = (url: string, body: unknown, token?: string) =>
  new Request(`http://test${url}`, {
    method: "DELETE",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });

beforeEach(async () => {
  await resetMatches();
  await resetUsers();
  await createMatch("demo", { looping: true });
  setKeys(true);
});
afterEach(() => {
  setKeys(false);
  setPushSender(null);
});
afterAll(async () => {
  await getPool().end();
});

describe("only real browser push services are accepted", () => {
  it("accepts Chrome, Firefox, Edge and Safari push addresses", () => {
    for (const u of [
      FCM,
      "https://updates.push.services.mozilla.com/wpush/v2/gAAA",
      "https://wns2-par02p.notify.windows.com/w/?token=abc",
      "https://web.push.apple.com/QGuQ",
    ]) {
      expect(isAllowedPushEndpoint(u), u).toBe(true);
    }
  });

  it("refuses anything our server should never call", () => {
    for (const u of [
      "http://fcm.googleapis.com/fcm/send/abc", // not https
      "https://fcm.googleapis.com:8443/x", // odd port
      "https://evil.example/fcm.googleapis.com",
      "https://fcm.googleapis.com.evil.example/x",
      "https://localhost/x",
      "https://169.254.169.254/latest",
      "https://user:pw@fcm.googleapis.com/x",
      "not a url",
      42,
      "https://fcm.googleapis.com/" + "a".repeat(1000),
    ]) {
      expect(isAllowedPushEndpoint(u), String(u).slice(0, 60)).toBe(false);
    }
  });
});

describe("turning wicket alerts on and off", () => {
  it("gives the public key, or null when alerts are not set up", async () => {
    expect(await (await getKey()).json()).toEqual({ publicKey: "BPubKeyForTests" });
    setKeys(false);
    expect(await (await getKey()).json()).toEqual({ publicKey: null });
  });

  it("needs a login", async () => {
    const res = await follow(post("/api/matches/demo/push", { subscription: sub() }), ctx("demo"));
    expect(res.status).toBe(401);
  });

  it("saves a fan's browser, reports it, and removes it again", async () => {
    const fan = await makeFan("Asha");
    const on = await follow(post("/api/matches/demo/push", { subscription: sub() }, fan.token), ctx("demo"));
    expect(on.status).toBe(201);
    expect((await subscriptionsFor("demo")).map((s) => s.endpoint)).toEqual([FCM]);

    const ask = () => following(get(`/api/matches/demo/push?endpoint=${encodeURIComponent(FCM)}`, fan.token), ctx("demo"));
    expect(await (await ask()).json()).toEqual({ following: true });

    // signing up twice keeps one row
    await follow(post("/api/matches/demo/push", { subscription: sub() }, fan.token), ctx("demo"));
    expect(await subscriptionsFor("demo")).toHaveLength(1);

    const off = await unfollow(del("/api/matches/demo/push", { endpoint: FCM }, fan.token), ctx("demo"));
    expect(off.status).toBe(200);
    expect(await subscriptionsFor("demo")).toHaveLength(0);
    expect(await (await ask()).json()).toEqual({ following: false });
  });

  it("refuses odd push addresses, missing keys, unknown matches, and a server with no keys", async () => {
    const fan = await makeFan("Ben");
    const send = (body: unknown, id = "demo") => follow(post(`/api/matches/${id}/push`, body, fan.token), ctx(id));
    expect((await send({ subscription: sub("https://evil.example/x") })).status).toBe(400);
    expect((await send({ subscription: { endpoint: FCM, keys: {} } })).status).toBe(400);
    expect((await send({})).status).toBe(400);
    expect((await send({ subscription: sub() }, "nope")).status).toBe(404);
    setKeys(false);
    expect((await send({ subscription: sub() })).status).toBe(503);
    expect(await subscriptionsFor("demo")).toHaveLength(0);
  });

  it("one fan cannot remove another fan's alerts", async () => {
    const a = await makeFan("Cara");
    const b = await makeFan("Dev");
    await follow(post("/api/matches/demo/push", { subscription: sub() }, a.token), ctx("demo"));
    await unfollow(del("/api/matches/demo/push", { endpoint: FCM }, b.token), ctx("demo"));
    expect(await subscriptionsFor("demo")).toHaveLength(1);
  });

  it(`caps one account at ${MAX_DEVICES_PER_USER} devices per match`, async () => {
    const fan = await makeFan("Eli");
    for (let i = 0; i < MAX_DEVICES_PER_USER; i++) {
      const res = await follow(post("/api/matches/demo/push", { subscription: sub(`${FCM}-${i}`) }, fan.token), ctx("demo"));
      expect(res.status).toBe(201);
    }
    const extra = await follow(post("/api/matches/demo/push", { subscription: sub(`${FCM}-x`) }, fan.token), ctx("demo"));
    expect(extra.status).toBe(429);
    // refreshing an existing device is still fine
    const again = await follow(post("/api/matches/demo/push", { subscription: sub(`${FCM}-0`) }, fan.token), ctx("demo"));
    expect(again.status).toBe(201);
  });
});

describe("sending the alert on a wicket", () => {
  const MATCH: MatchInfo = { id: "demo", teamA: "India", teamB: "Australia", oversLimit: 20 };
  const ball = (seq: number, over: number, ballInOver: number, extra: Partial<Ball> = {}): Ball => ({
    seq, innings: 1, over, ballInOver, batsman: "Kohli", bowler: "Starc", runs: 1, extraType: null, extraRuns: 0,
    isLegal: true, isWicket: false, wicketKind: null, commentary: null, ...extra,
  });
  const wicket = ball(3, 0, 3, { runs: 0, isWicket: true, wicketKind: "bowled", commentary: "OUT! Kohli is bowled by Starc." });
  const sofar = [ball(1, 0, 1), ball(2, 0, 2), wicket];

  async function follower(name: string, endpoint: string) {
    const fan = await makeFan(name);
    await follow(post("/api/matches/demo/push", { subscription: sub(endpoint) }, fan.token), ctx("demo"));
  }

  it("writes a short alert with the score after the wicket", () => {
    expect(wicketAlert(MATCH, sofar, wicket)).toEqual({
      title: "WICKET! India 2/1",
      body: "OUT! Kohli is bowled by Starc. (0.3 ov)",
      url: "/match/demo",
      tag: "wicket-demo",
    });
  });

  it("sends to every follower of the match, and to nobody for a normal ball", async () => {
    await follower("Fay", `${FCM}-1`);
    await follower("Gus", `${FCM}-2`);
    const got: { endpoint: string; payload: unknown; topic: string }[] = [];
    setPushSender(async (s, payload, _keys, topic) => {
      got.push({ endpoint: s.endpoint, payload: JSON.parse(payload), topic });
    });

    expect(await notifyWicket(MATCH, sofar.slice(0, 2), ball(2, 0, 2))).toBe(0);
    expect(got).toHaveLength(0);

    expect(await notifyWicket(MATCH, sofar, wicket)).toBe(2);
    expect(got.map((g) => g.endpoint).sort()).toEqual([`${FCM}-1`, `${FCM}-2`]);
    expect(got[0].payload).toMatchObject({ title: "WICKET! India 2/1", url: "/match/demo" });
    expect(got[0].topic).toBe("wicket-demo");
  });

  it("forgets browsers the push service says are gone, and keeps going after other failures", async () => {
    await follower("Hal", `${FCM}-gone`);
    await follower("Ivy", `${FCM}-flaky`);
    await follower("Jo", `${FCM}-ok`);
    const sender: PushSender = async (s) => {
      if (s.endpoint.endsWith("gone")) throw Object.assign(new Error("Gone"), { statusCode: 410 });
      if (s.endpoint.endsWith("flaky")) throw Object.assign(new Error("Server error"), { statusCode: 500 });
    };
    setPushSender(sender);
    const errors = console.error;
    console.error = () => {};
    try {
      expect(await notifyWicket(MATCH, sofar, wicket)).toBe(1);
    } finally {
      console.error = errors;
    }
    expect((await subscriptionsFor("demo")).map((s) => s.endpoint).sort()).toEqual([`${FCM}-flaky`, `${FCM}-ok`]);
  });

  it("does nothing when the server has no push keys", async () => {
    await follower("Kim", `${FCM}-1`);
    let calls = 0;
    setPushSender(async () => {
      calls++;
    });
    setKeys(false);
    expect(await notifyWicket(MATCH, sofar, wicket)).toBe(0);
    expect(calls).toBe(0);
  });

  it("is triggered by the simulator when it bowls a wicket", async () => {
    await follower("Lee", `${FCM}-1`);
    const titles: string[] = [];
    setPushSender(async (_s, payload) => {
      titles.push(JSON.parse(payload).title);
    });
    const { bowlNextBall } = await import("@/server/simulator/service");
    const match = (await getMatch("demo"))!;
    let wickets = 0;
    for (let i = 0; i < 120 && wickets < 2; i++) {
      const b = await bowlNextBall(match.id);
      if (b?.isWicket) wickets++;
    }
    await new Promise((r) => setTimeout(r, 200)); // alerts go out in the background
    expect(wickets).toBeGreaterThan(0);
    expect(titles).toHaveLength(wickets);
    expect(titles[0]).toMatch(/^WICKET! (India|Australia) \d+\/1$/);
  });
});
