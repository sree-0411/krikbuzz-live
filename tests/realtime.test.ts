import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WebSocket } from "ws";
import { getPool } from "@/server/db/pool";
import * as repo from "@/server/matches/repo";
import { attachWebSocket, type Hub } from "@/server/realtime/hub";
import { bowlNextBall } from "@/server/simulator/service";
import { seededRng } from "@/server/simulator/generate";
import { createMatch, resetMatches } from "./helpers";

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
  await createMatch("demo", { looping: true });
});
afterEach(() => {
  open.splice(0).forEach((ws) => ws.terminate());
});

interface Fan {
  ws: WebSocket;
  seqs: number[];
  at: number[]; // when each ball arrived
  raw: { type: string; seq: number }[];
}

// A pretend phone: connects, and writes down every message it receives.
function connect(matchId: string, since?: number): Promise<Fan> {
  return new Promise((resolve, reject) => {
    const q = since === undefined ? "" : `&since=${since}`;
    const ws = new WebSocket(`ws://localhost:${port}/ws?matchId=${matchId}${q}`);
    open.push(ws);
    const fan: Fan = { ws, seqs: [], at: [], raw: [] };
    ws.on("message", (data) => {
      const msg = JSON.parse(data.toString());
      fan.raw.push(msg);
      fan.seqs.push(msg.seq);
      fan.at.push(Date.now());
    });
    ws.on("open", () => resolve(fan));
    ws.on("error", reject);
  });
}

async function until(check: () => boolean, ms = 3000) {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > ms) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const bowl = async (n: number, seed = 1) => {
  const rng = seededRng(seed);
  for (let i = 0; i < n; i++) await bowlNextBall("demo", rng);
};

describe("every ball reaches every fan, fast", () => {
  it("50 fans each get every ball, in order, within 1 second", async () => {
    const fans = await Promise.all(Array.from({ length: 50 }, () => connect("demo", 0)));
    await until(() => hub.connectionCount() === 50);

    const rng = seededRng(7);
    const sentAt: number[] = [];
    for (let i = 0; i < 12; i++) {
      sentAt.push(Date.now());
      await bowlNextBall("demo", rng);
    }
    await until(() => fans.every((f) => f.seqs.length === 12));

    let slowest = 0;
    for (const fan of fans) {
      expect(fan.seqs).toEqual(range(1, 12));
      expect(fan.raw.every((m) => m.type === "ball")).toBe(true);
      fan.at.forEach((t, i) => (slowest = Math.max(slowest, t - sentAt[i])));
    }
    expect(slowest).toBeLessThan(1000);
    console.log(`50 fans x 12 balls: slowest delivery ${slowest} ms`);
  });

  it("a ball is only announced after it is saved", async () => {
    const fan = await connect("demo", 0);
    await bowl(3);
    await until(() => fan.seqs.length === 3);
    const { rows } = await getPool().query("SELECT seq FROM balls WHERE match_id = 'demo' ORDER BY seq");
    expect(rows.map((r) => r.seq)).toEqual(fan.seqs);
  });

  it("fans of one match never receive another match's balls", async () => {
    await createMatch("other");
    const demoFan = await connect("demo", 0);
    const otherFan = await connect("other", 0);
    await bowl(4);
    await until(() => demoFan.seqs.length === 4);
    await new Promise((r) => setTimeout(r, 150));
    expect(otherFan.seqs).toEqual([]);
  });
});

describe("a reconnecting fan gets every missed ball, in order, before live ones", () => {
  it("replays what was missed, then continues live with no gap or repeat", async () => {
    await bowl(10);
    const first = await connect("demo", 0);
    await until(() => first.seqs.length === 10);
    expect(first.seqs).toEqual(range(1, 10));

    first.ws.close(); // the phone loses signal
    await until(() => hub.connectionCount() === 0);
    await bowl(5, 2); // balls 11 to 15 happen while they are away

    const back = await connect("demo", 10); // "my last ball was 10"
    await until(() => back.seqs.length === 5);
    expect(back.seqs).toEqual(range(11, 15));

    await bowl(3, 3); // and then live balls
    await until(() => back.seqs.length === 8);
    expect(back.seqs).toEqual(range(11, 18));
  });

  it("a fan already up to date gets nothing old, only new balls", async () => {
    await bowl(6);
    const fan = await connect("demo", 6);
    await new Promise((r) => setTimeout(r, 150));
    expect(fan.seqs).toEqual([]);
    await bowl(1, 4);
    await until(() => fan.seqs.length === 1);
    expect(fan.seqs).toEqual([7]);
  });

  it("connecting in the middle of a busy match loses and repeats nothing", async () => {
    await bowl(5);
    let stop = false;
    const producer = (async () => {
      const rng = seededRng(9);
      for (let i = 0; i < 40; i++) {
        await bowlNextBall("demo", rng);
        await new Promise((r) => setTimeout(r, 4));
      }
      stop = true;
    })();

    await new Promise((r) => setTimeout(r, 40)); // join while balls are still being bowled
    const fan = await connect("demo", 0);
    await producer;
    expect(stop).toBe(true);
    await until(() => fan.seqs.length === 45);
    expect(fan.seqs).toEqual(range(1, 45));
  });

  it("a ball bowled at the very moment a fan joins is never lost", async () => {
    // Try many different timings: the ball is saved while the fan's replay is still running.
    // It is the LAST ball, so nothing later could repair a missed one.
    const rng = seededRng(11);
    for (let i = 0; i < 40; i++) {
      const { rows } = await getPool().query("SELECT COALESCE(MAX(seq), 0) AS last FROM balls WHERE match_id = 'demo'");
      const last = Number(rows[0].last);
      const [fan] = await Promise.all([
        new Promise<Fan>((resolve) => setTimeout(() => resolve(connect("demo", last)), (i % 10) * 2)),
        bowlNextBall("demo", rng),
      ]);
      await until(() => fan.seqs.length === 1);
      expect(fan.seqs).toEqual([last + 1]);
      fan.ws.terminate();
    }
  });

  it("a ball announced in the middle of a fan's replay is still delivered", async () => {
    await bowl(3);
    const readFromDatabase = repo.ballsSince;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let paused!: () => void;
    const isPaused = new Promise<void>((resolve) => (paused = resolve));

    // Freeze the fan's replay just AFTER it has read the database, so it has not seen ball 4.
    const spy = vi.spyOn(repo, "ballsSince").mockImplementationOnce(async (...args) => {
      const rows = await readFromDatabase(...args);
      paused();
      await gate;
      return rows;
    });

    const joining = connect("demo", 3);
    await isPaused;
    await bowl(1, 8); // ball 4 is saved and announced while that replay is frozen
    release();

    const fan = await joining;
    await until(() => fan.seqs.length === 1);
    expect(fan.seqs).toEqual([4]);
    spy.mockRestore();
  });

  it("many fans reconnecting at once all get the same complete history", async () => {
    await bowl(30);
    const fans = await Promise.all([0, 5, 12, 29, 30].map((s) => connect("demo", s)));
    await bowl(2, 5);
    await until(() => fans.every((f, i) => f.seqs.length === [32, 27, 20, 3, 2][i]));
    expect(fans[0].seqs).toEqual(range(1, 32));
    expect(fans[1].seqs).toEqual(range(6, 32));
    expect(fans[2].seqs).toEqual(range(13, 32));
    expect(fans[3].seqs).toEqual([30, 31, 32]);
    expect(fans[4].seqs).toEqual([31, 32]);
  });
});

// Stores `count` made-up balls quickly (straight into the database), as if the match had run for hours.
async function storeHistory(count: number) {
  await getPool().query(
    `INSERT INTO balls (match_id, seq, innings, over, ball_in_over, batsman, bowler, runs,
                        extra_type, extra_runs, is_legal, is_wicket, wicket_kind, commentary)
     SELECT 'demo', n, 1, ((n - 1) / 6) % 20, ((n - 1) % 6) + 1, 'Batter', 'Bowler', 1,
            NULL, 0, true, false, NULL, 'A long line of commentary, so each ball is a realistic size on the wire.'
     FROM generate_series(1, $1) AS n`,
    [count],
  );
}

describe("a fan who asks for a long history", () => {
  it("a slow phone joining with since=0 is sent everything, then live balls, and is not dropped", async () => {
    await storeHistory(20_000); // several MB: far more than the 1 MB a live fan may fall behind
    const fan = await connect("demo", 0);
    // the phone stops reading for a while, as a slow network would
    const socket = (fan.ws as unknown as { _socket: { pause(): void; resume(): void } })._socket;
    socket.pause();
    await new Promise((r) => setTimeout(r, 1500));
    socket.resume();

    await until(() => fan.seqs.length >= 20_000, 20_000);
    expect(fan.ws.readyState).toBe(WebSocket.OPEN);
    expect(fan.seqs).toEqual(range(1, 20_000));

    const live = await repo.insertBall("demo", {
      innings: 1, over: 0, ballInOver: 1, batsman: "A", bowler: "B", runs: 4,
      extraType: null, extraRuns: 0, isLegal: true, isWicket: false, wicketKind: null,
    });
    const { publishBall } = await import("@/server/realtime/publish");
    publishBall("demo", live!);
    await until(() => fan.seqs.at(-1) === 20_001);
    expect(fan.seqs.length).toBe(20_001);
  }, 40_000);

  it("stops reading the database as soon as a fan leaves in the middle of a replay", async () => {
    await storeHistory(20_000);
    const spy = vi.spyOn(repo, "ballsSince");
    try {
      const fan = await connect("demo", 0);
      fan.ws.terminate(); // gone at once, long before 20,000 balls could be sent
      await until(() => hub.connectionCount() === 0);
      await new Promise((r) => setTimeout(r, 500));
      const callsSoon = spy.mock.calls.length;
      await new Promise((r) => setTimeout(r, 500));
      // an abandoned replay would keep reading the same balls forever
      expect(spy.mock.calls.length).toBe(callsSoon);
      expect(callsSoon).toBeLessThanOrEqual(3);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("bad connections are refused clearly", () => {
  function status(path: string): Promise<number> {
    return new Promise((resolve) => {
      const ws = new WebSocket(`ws://localhost:${port}${path}`);
      ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
      ws.on("open", () => {
        ws.terminate();
        resolve(101);
      });
      ws.on("error", () => undefined);
    });
  }

  it("rejects a bad since, a missing matchId and an unknown match", async () => {
    expect(await status("/ws?matchId=demo&since=abc")).toBe(400);
    expect(await status("/ws?matchId=demo&since=-3")).toBe(400);
    expect(await status("/ws")).toBe(400);
    expect(await status("/ws?matchId=nope")).toBe(404);
    expect(await status("/ws?matchId=demo")).toBe(101); // since is optional
  });
});
