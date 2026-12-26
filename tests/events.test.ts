import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { getPool } from "@/server/db/pool";
import { POST as sendChat } from "@/app/api/matches/[id]/chat/route";
import { POST as predict } from "@/app/api/matches/[id]/predictions/route";
import { attachWebSocket, type Hub } from "@/server/realtime/hub";
import { bowlNextBall } from "@/server/simulator/service";
import { seededRng } from "@/server/simulator/generate";
import { createMatch, ctx, makeFan, post, resetMatches, resetUsers } from "./helpers";

let server: Server;
let hub: Hub;
let port: number;
const open: WebSocket[] = [];

beforeAll(async () => {
  server = createServer();
  hub = attachWebSocket(server);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await hub.close();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await getPool().end();
});
beforeEach(async () => {
  await resetMatches();
  await resetUsers();
  await createMatch("demo", { looping: true });
  await createMatch("other", { looping: true });
});
afterEach(() => {
  open.splice(0).forEach((ws) => ws.terminate());
});

type Msg = { type: string; seq?: number; [key: string]: unknown };

// A pretend phone that writes down every message it gets.
function connect(matchId: string, extra = ""): Promise<Msg[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${port}/ws?matchId=${matchId}${extra}`);
    open.push(ws);
    const got: Msg[] = [];
    ws.on("message", (d) => got.push(JSON.parse(d.toString())));
    ws.on("open", () => resolve(got));
    ws.on("error", reject);
  });
}

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}
const settle = () => new Promise((r) => setTimeout(r, 150));
const ofType = (msgs: Msg[], type: string) => msgs.filter((m) => m.type === type);

describe("how many fans are watching", () => {
  it("goes only to connections that ask for it, as one message per change, and follows leaves", async () => {
    const a = await connect("demo", "&presence=1");
    const b = await connect("demo", "&presence=1");
    const plain = await connect("demo"); // like a test client that expects nothing but balls
    const elsewhere = await connect("other", "&presence=1");

    // each match sends its own count on its own timer, so wait for both matches
    await until(
      () =>
        ofType(a, "presence").length > 0 &&
        ofType(b, "presence").length > 0 &&
        ofType(elsewhere, "presence").length > 0,
    );
    // three joins close together are sent as one count, not three
    expect(ofType(a, "presence")).toEqual([{ type: "presence", matchId: "demo", watchers: 3 }]);
    expect(ofType(b, "presence")).toEqual([{ type: "presence", matchId: "demo", watchers: 3 }]);
    expect(plain).toEqual([]);
    expect(ofType(elsewhere, "presence").at(-1)).toEqual({ type: "presence", matchId: "other", watchers: 1 });

    open[2].close(); // the plain client leaves
    await until(() => ofType(a, "presence").length === 2);
    expect(ofType(a, "presence")[1]).toMatchObject({ watchers: 2 });
  });
});

describe("chat over the live line", () => {
  it("reaches every fan in the match straight away, and nobody in another match", async () => {
    const fans = await Promise.all(Array.from({ length: 10 }, () => connect("demo")));
    const elsewhere = await connect("other");
    const asha = await makeFan("Asha");

    const sentAt = Date.now();
    const res = await sendChat(post("/api/matches/demo/chat", { text: "What a game!" }, asha.token), ctx("demo"));
    expect(res.status).toBe(201);

    await until(() => fans.every((f) => ofType(f, "chat").length === 1));
    expect(Date.now() - sentAt).toBeLessThan(1000);
    for (const f of fans) {
      expect(ofType(f, "chat")[0]).toMatchObject({ type: "chat", matchId: "demo", name: "Asha", text: "What a game!" });
      expect(ofType(f, "chat")[0]).not.toHaveProperty("seq"); // only balls carry a seq
      expect(JSON.stringify(f)).not.toContain("@"); // no email addresses on the line
    }
    await settle();
    expect(elsewhere).toEqual([]);
  });

  it("never shows a refused message to anyone", async () => {
    const watcher = await connect("demo");
    const asha = await makeFan("Asha");
    const res = await sendChat(post("/api/matches/demo/chat", { text: "you are a moron" }, asha.token), ctx("demo"));
    expect(res.status).toBe(422);
    await settle();
    expect(watcher).toEqual([]);
  });
});

describe("the live leaderboard", () => {
  it("pushes new standings the moment an over is scored, and balls keep their own order", async () => {
    const watcher = await connect("demo");
    const asha = await makeFan("Asha");
    const ravi = await makeFan("Ravi");
    await predict(
      post("/api/matches/demo/predictions", { innings: 1, over: 0, bucket: "0-5" }, asha.token),
      ctx("demo"),
    );
    await predict(
      post("/api/matches/demo/predictions", { innings: 1, over: 0, bucket: "11+" }, ravi.token),
      ctx("demo"),
    );

    const rng = seededRng(5);
    let last = null;
    do last = await bowlNextBall("demo", rng);
    while (!(last?.isLegal && last.ballInOver === 6));

    await until(() => ofType(watcher, "leaderboard").length === 1);
    const board = ofType(watcher, "leaderboard")[0] as unknown as {
      matchId: string;
      leaderboard: { name: string; points: number }[];
    };
    expect(board.matchId).toBe("demo");
    expect(board.leaderboard.map((r) => r.name).sort()).toEqual(["Asha", "Ravi"]);
    // one of them is 10 or 3 or 0 points: the two guesses are 2 buckets apart, so they cannot both score 10
    expect(board.leaderboard.reduce((sum, r) => sum + r.points, 0)).toBeGreaterThan(0);

    // balls still arrive complete and in order alongside the other message types
    const seqs = ofType(watcher, "ball").map((m) => m.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(seqs.length).toBeGreaterThanOrEqual(6);
  });

  it("sends nothing when no one had guessed that over", async () => {
    const watcher = await connect("demo");
    const rng = seededRng(5);
    let last = null;
    do last = await bowlNextBall("demo", rng);
    while (!(last?.isLegal && last.ballInOver === 6));
    await settle();
    expect(ofType(watcher, "leaderboard")).toEqual([]);
  });
});
