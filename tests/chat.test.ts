import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db/pool";
import { POST as sendChat, GET as listChat } from "@/app/api/matches/[id]/chat/route";
import { createSlidingWindowLimiter } from "@/server/chat/rateLimit";
import { moderate, type ModerationLayer } from "@/server/chat/moderation";
import { createMatch, ctx, get, makeFan, post, resetMatches, resetUsers } from "./helpers";

beforeEach(async () => {
  await resetMatches();
  await resetUsers();
  await createMatch("demo", { looping: true });
});
afterAll(async () => {
  await getPool().end();
});

// ---------- moderation ----------

describe("moderation word list", () => {
  const blocked = [
    "you idiot",
    "What the fuck was that shot",
    "f*ck this umpire",
    "sh!t bowling",
    "fuuuuuck",
    "F U C K",
    "u r a idiot",
    "you are a moron",
    "go and kill yourself",
    "M@darchod",
    "tu chutiya hai",
    "you are trash",
    "ASS!",
    "bastards",
  ];
  const allowed = [
    "Great six by Kohli!",
    "What a stupid shot, he should have left that",
    "That was a niggling injury",
    "Brilliant assist on the boundary",
    "You beauty! Brilliant catch",
    "Over 4 went for 18 runs",
    "This pitch is trash for batting", // rude about a pitch, not aimed at a person
    "Hello from Chennai",
    "laudable effort by the bowlers",
    "Pass the grass roller",
    "WHAT A GAME!!!",
    "6 4 4 W what an over",
    "class act",
  ];

  // Wishing harm on someone. The toxicity model only rates these "unsure", so the word list must catch them.
  const wishedHarm = [
    "i hate this guy he shouldnt be able to play the game for rest of his life god should make him handicapped",
    "god should make him handicapped",
    "i hope he breaks his leg",
    "someone should break his legs",
    "he should die",
    "he deserves to die",
    "i hope he gets injured and never plays again",
    "may he get cancer",
    "i wish he was dead",
    "pray that umpire gets run over",
    "h0pe he d1es",
  ];
  const harshButFine = [
    "i hate this guy he should be not able to play this game for his rest of his life",
    "he should be banned for life, worst player ever",
    "I hope he doesn't get injured",
    "hope he is not injured, he limped off",
    "he should have killed the chase much earlier",
    "you should be a die hard fan to watch this",
    "the pitch should be dead flat for batting",
    "hope he recovers from that injury soon",
    "what a shot, he killed it",
    "the umpire must be blind",
    "he should not die on the field in this heat, give him water",
  ];
  it.each(wishedHarm)("blocks wishing harm: %s", async (text) => {
    expect((await moderate(text)).allowed).toBe(false);
  });
  it.each(harshButFine)("allows harsh opinions and normal cricket talk: %s", async (text) => {
    expect((await moderate(text)).allowed).toBe(true);
  });

  it.each(blocked)("blocks: %s", async (text) => {
    expect((await moderate(text)).allowed).toBe(false);
  });

  it.each(allowed)("allows: %s", async (text) => {
    expect((await moderate(text)).allowed).toBe(true);
  });

  it("stops at the first layer that objects and skips the rest", async () => {
    const calls: string[] = [];
    const yes: ModerationLayer = { name: "yes", check: () => (calls.push("yes"), { allowed: true }) };
    const no: ModerationLayer = { name: "no", check: () => (calls.push("no"), { allowed: false, layer: "no", reason: "nope" }) };
    const never: ModerationLayer = { name: "never", check: () => (calls.push("never"), { allowed: true }) };
    const verdict = await moderate("hello", [yes, no, never]);
    expect(verdict).toEqual({ allowed: false, layer: "no", reason: "nope" });
    expect(calls).toEqual(["yes", "no"]);
  });
});

// ---------- rate limiter ----------

describe("sliding window rate limiter", () => {
  it("allows 5 per 10 seconds, then says how long to wait", async () => {
    let now = 1_000_000;
    const limiter = createSlidingWindowLimiter(5, 10_000, () => now);

    for (let i = 0; i < 5; i++) {
      expect((await limiter.take("fan")).ok).toBe(true);
      now += 500; // five messages in 2.5 seconds
    }
    const refused = await limiter.take("fan");
    expect(refused.ok).toBe(false);
    expect(refused.retryAfterMs).toBe(10_000 - 2_500); // the oldest message expires 10 s after it was sent

    now += refused.retryAfterMs - 1;
    expect((await limiter.take("fan")).ok).toBe(false); // 1 ms too early
    now += 1;
    expect((await limiter.take("fan")).ok).toBe(true); // the oldest message has just expired
  });

  it("does not extend the wait when a refused message is retried", async () => {
    let now = 0;
    const limiter = createSlidingWindowLimiter(2, 10_000, () => now);
    await limiter.take("fan");
    await limiter.take("fan");
    for (let i = 0; i < 20; i++) {
      now += 100;
      expect((await limiter.take("fan")).ok).toBe(false); // hammering does not make it worse
    }
    now = 10_001;
    expect((await limiter.take("fan")).ok).toBe(true);
  });

  it("counts every fan separately", async () => {
    const limiter = createSlidingWindowLimiter(1, 10_000, () => 0);
    expect((await limiter.take("a")).ok).toBe(true);
    expect((await limiter.take("a")).ok).toBe(false);
    expect((await limiter.take("b")).ok).toBe(true);
  });
});

// ---------- the API ----------

const send = (token: string | undefined, body: unknown, id = "demo") =>
  sendChat(post(`/api/matches/${id}/chat`, body, token), ctx(id));
const count = async () => Number((await getPool().query("SELECT COUNT(*) FROM chat_messages")).rows[0].count);

describe("POST /api/matches/:id/chat", () => {
  it("needs a login", async () => {
    expect((await send(undefined, { text: "hi" })).status).toBe(401);
  });

  it("answers 404 for an unknown match", async () => {
    const fan = await makeFan("Asha");
    expect((await send(fan.token, { text: "hi" }, "nope")).status).toBe(404);
  });

  it("refuses empty, missing and over-long text with 400", async () => {
    const fan = await makeFan("Asha");
    expect((await send(fan.token, { text: "   " })).status).toBe(400);
    expect((await send(fan.token, {})).status).toBe(400);
    expect((await send(fan.token, { text: 42 })).status).toBe(400);
    expect((await send(fan.token, { text: "x".repeat(501) })).status).toBe(400);
    expect((await send(fan.token, { text: "x".repeat(500) })).status).toBe(201);
  });

  it("saves a message and shows it in the chat history, oldest first, with the sender's name", async () => {
    const fan = await makeFan("Asha");
    const res = await send(fan.token, { text: "  What a game!  " });
    expect(res.status).toBe(201);
    const { message } = await res.json();
    expect(message).toMatchObject({ matchId: "demo", name: "Asha", text: "What a game!" });
    await send(fan.token, { text: "Second message" });

    const history = await (await listChat(get("/api/matches/demo/chat"), ctx("demo"))).json();
    expect(history.messages.map((m: { text: string }) => m.text)).toEqual(["What a game!", "Second message"]);
    expect(JSON.stringify(history)).not.toContain("@"); // no email addresses
  });

  it("allows 5 messages per 10 seconds and refuses the 6th with 429 and Retry-After", async () => {
    const fan = await makeFan("Asha");
    const other = await makeFan("Ravi");
    for (let i = 1; i <= 5; i++) expect((await send(fan.token, { text: `message ${i}` })).status).toBe(201);

    const refused = await send(fan.token, { text: "message 6" });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(Number(refused.headers.get("retry-after"))).toBeLessThanOrEqual(10);
    expect((await refused.json()).error).toMatch(/too fast/);
    expect(await count()).toBe(5); // the refused one was not saved

    expect((await send(other.token, { text: "I am a different fan" })).status).toBe(201); // not affected
  });

  it("refuses abusive text with 422 and saves nothing", async () => {
    const fan = await makeFan("Asha");
    const res = await send(fan.token, { text: "you are a moron" });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/abusive/);
    expect(await count()).toBe(0);
    const history = await (await listChat(get("/api/matches/demo/chat"), ctx("demo"))).json();
    expect(history.messages).toEqual([]);
  });

  it("history needs no login, only returns this match's messages, and checks the limit", async () => {
    await createMatch("other");
    const fan = await makeFan("Asha");
    await send(fan.token, { text: "in demo" });
    await send(fan.token, { text: "in other" }, "other");
    const demo = await (await listChat(get("/api/matches/demo/chat"), ctx("demo"))).json();
    expect(demo.messages.map((m: { text: string }) => m.text)).toEqual(["in demo"]);
    expect((await listChat(get("/api/matches/demo/chat?limit=0"), ctx("demo"))).status).toBe(400);
    expect((await listChat(get("/api/matches/nope/chat"), ctx("nope"))).status).toBe(404);
  });
});
