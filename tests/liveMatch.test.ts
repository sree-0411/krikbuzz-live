import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveMatchConnection, type LiveBall, type LiveStatus } from "@/lib/liveMatch";

// A pretend browser WebSocket we fully control.
class FakeSocket {
  static OPEN = 1;
  static instances: FakeSocket[] = [];
  readyState = 0;
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }
  // Like a real browser: after close() the "closed" event arrives a moment later.
  close() {
    this.closed = true;
    this.readyState = 3;
    setTimeout(() => this.onclose?.(), 0);
  }
  // test helpers
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  ball(seq: number) {
    this.onmessage?.({ data: JSON.stringify(mk(seq)) });
  }
  serverClosed() {
    this.readyState = 3;
    this.onclose?.();
  }
  get since() {
    return Number(new URL(this.url).searchParams.get("since"));
  }
}

const mk = (seq: number): LiveBall => ({
  type: "ball", matchId: "demo", seq, innings: 1, over: 0, ballInOver: 1, batsman: "A", bowler: "B",
  runs: 0, extraType: null, extraRuns: 0, isLegal: true, isWicket: false, wicketKind: null, commentary: null,
});

let received: number[];
let statuses: LiveStatus[];
let caught: number[]; // each "you missed N balls" report
let httpBalls: LiveBall[] | "fail" | "error500";
let httpCalls: string[];
let conn: LiveMatchConnection;

const sockets = () => FakeSocket.instances;
const latest = () => FakeSocket.instances[FakeSocket.instances.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
  FakeSocket.instances = [];
  received = [];
  statuses = [];
  caught = [];
  httpBalls = [];
  httpCalls = [];
  vi.stubGlobal("WebSocket", FakeSocket);
  vi.stubGlobal("location", { protocol: "https:", host: "example.test" });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      httpCalls.push(url);
      if (httpBalls === "fail") throw new TypeError("network down");
      if (httpBalls === "error500") return { ok: false, json: async () => ({}) };
      return { ok: true, json: async () => ({ balls: httpBalls }) };
    }),
  );
  conn = new LiveMatchConnection({
    matchId: "demo",
    onBalls: (b) => received.push(...b.map((x) => x.seq)),
    onStatus: (s, n) => {
      statuses.push(s);
      if (n !== undefined) caught.push(n);
    },
  });
});
afterEach(() => {
  conn.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

describe("normal use", () => {
  it("connects with the last seq it has and receives balls in order", async () => {
    conn.start(20);
    expect(latest().url).toBe("wss://example.test/ws?matchId=demo&since=20");
    latest().open();
    expect(statuses.at(-1)).toBe("live");
    latest().ball(21);
    latest().ball(22);
    latest().ball(22); // a repeat is ignored
    expect(received).toEqual([21, 22]);
  });

  it("does not touch HTTP while balls keep arriving", async () => {
    conn.start(0);
    latest().open();
    for (let seq = 1; seq <= 10; seq++) {
      await advance(3000);
      latest().ball(seq);
    }
    expect(httpCalls).toEqual([]);
    expect(sockets()).toHaveLength(1);
  });

  it("reconnects after a clean close, asking from where it left off", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    latest().ball(2);
    latest().serverClosed();
    expect(statuses.at(-1)).toBe("reconnecting");
    await advance(2000);
    expect(sockets()).toHaveLength(2);
    expect(latest().since).toBe(2);
  });
});

describe("watchdog: a connection that died silently", () => {
  it("finds missed balls over HTTP, delivers them, and replaces the dead connection", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    const dead = latest();

    httpBalls = [mk(2), mk(3), mk(4)]; // happened while the line was dead
    await advance(14_000); // 10 s of silence, then the next health check

    expect(httpCalls.at(-1)).toContain("since=1");
    expect(received).toEqual([1, 2, 3, 4]);
    expect(dead.closed).toBe(true);
    expect(statuses).toContain("reconnecting");
    await advance(2000);
    expect(sockets().length).toBeGreaterThan(1);
    expect(latest().since).toBe(4);
  });

  it("reconnects when the server cannot be reached at all", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    const dead = latest();

    httpBalls = "fail";
    await advance(14_000);
    expect(dead.closed).toBe(true);
    expect(statuses.at(-1)).toBe("reconnecting");
  });

  it("leaves a healthy but quiet connection alone, and re-checks only every 10 seconds", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    const socket = latest();

    httpBalls = []; // genuinely nothing happening (between overs)
    await advance(14_000);
    expect(httpCalls).toHaveLength(1);
    expect(socket.closed).toBe(false);
    expect(statuses.at(-1)).toBe("live");

    await advance(6_000); // too soon to ask again
    expect(httpCalls).toHaveLength(1);
    await advance(8_000);
    expect(httpCalls).toHaveLength(2);
  });

  it("ignores a server hiccup (HTTP 500) instead of resetting a working line", async () => {
    conn.start(0);
    latest().open();
    const socket = latest();
    httpBalls = "error500";
    await advance(14_000);
    expect(socket.closed).toBe(false);
  });
});

describe("a connection attempt that never finishes", () => {
  it("is abandoned after 8 seconds and tried again", async () => {
    conn.start(5);
    const first = latest();
    expect(first.readyState).toBe(0); // still connecting, never opens
    await advance(8_500);
    expect(first.closed).toBe(true);
    await advance(2000);
    expect(sockets().length).toBeGreaterThan(1);
    expect(latest().since).toBe(5);
  });

  it("while offline, the HTTP check still brings in balls", async () => {
    conn.start(5);
    httpBalls = [mk(6), mk(7)];
    await advance(3_500);
    expect(received).toEqual([6, 7]);
  });
});

describe("out-of-order balls", () => {
  it("never accepts a ball that skips a number: reconnects to fill the hole", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    const first = latest();
    latest().ball(3); // ball 2 never arrived
    expect(received).toEqual([1]);
    expect(first.closed).toBe(true);
    await advance(2000);
    expect(latest().since).toBe(1); // asks again from 1, so the server sends 2, 3, ...
  });
});

describe("the demo network drop", () => {
  it("ignores everything while cut, then reconnects from the last ball it had", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    const before = sockets().length;

    conn.dropFor(10_000);
    await advance(5_000);
    expect(sockets().length).toBe(before); // no reconnect attempts during the cut
    httpBalls = [mk(2)];
    await advance(3_000);
    expect(received).toEqual([1]); // HTTP backup is also blocked

    await advance(4_000); // the cut is over
    expect(sockets().length).toBe(before + 1);
    expect(latest().since).toBe(1);
  });
});

describe("the missed-balls count", () => {
  it("counts every ball missed: those filled in by the HTTP backup AND those replayed on reconnect", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    latest().serverClosed(); // outage begins after ball 1

    await advance(1_600); // the first retry is made, but the network is still dead so it stays "connecting"
    const retry = latest();
    expect(retry.since).toBe(1);

    httpBalls = [mk(2), mk(3)]; // meanwhile the HTTP backup check brings in two balls
    await advance(2_500);
    expect(received).toEqual([1, 2, 3]);

    retry.open(); // the network is back; the server replays everything after ball 1
    [2, 3, 4, 5, 6].forEach((seq) => retry.ball(seq)); // 2 and 3 are repeats and are ignored
    await advance(2_500); // the replay has gone quiet
    expect(received).toEqual([1, 2, 3, 4, 5, 6]);
    expect(caught).toEqual([5]); // balls 2 to 6 in total, not just the ones replayed last
  });

  it("does not count a normal live ball that arrives well after the replay", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    latest().serverClosed();
    await advance(2_000);
    latest().open();
    latest().ball(2);
    latest().ball(3);
    await advance(2_000);
    latest().ball(4); // a normal live ball, 3 seconds later
    await advance(3_000);
    expect(caught).toEqual([2]);
  });

  it("says nothing when no balls were missed", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    latest().serverClosed();
    await advance(2_000);
    latest().open();
    await advance(3_000);
    expect(caught).toEqual([]);
  });

  it("reports the total once, even if the connection drops twice before it settles", async () => {
    conn.start(0);
    latest().open();
    latest().ball(1);
    latest().serverClosed();
    await advance(2_000);
    latest().open();
    latest().ball(2);
    latest().serverClosed(); // drops again straight away
    await advance(2_500);
    latest().open();
    latest().ball(3);
    latest().ball(4);
    await advance(2_500);
    expect(caught).toEqual([3]); // from ball 1: balls 2, 3 and 4
  });
});

describe("chat and leaderboard messages", () => {
  let events: { type: string }[];
  let withEvents: LiveMatchConnection;

  beforeEach(() => {
    conn.stop(); // the default connection from the outer setup is not used here
    events = [];
    withEvents = new LiveMatchConnection({
      matchId: "demo",
      onBalls: (b) => received.push(...b.map((x) => x.seq)),
      onStatus: () => {},
      onEvent: (e) => events.push(e),
    });
  });
  afterEach(() => withEvents.stop());

  const send = (msg: object) => latest().onmessage?.({ data: JSON.stringify(msg) });

  it("hands them to the screen without disturbing the order of balls", () => {
    withEvents.start(0);
    latest().open();
    latest().ball(1);
    send({ type: "chat", id: 1, matchId: "demo", userId: "u", name: "Asha", text: "hi", createdAt: "2026-01-01T00:00:00Z" });
    send({ type: "leaderboard", matchId: "demo", leaderboard: [] });
    latest().ball(2);
    expect(events.map((e) => e.type)).toEqual(["chat", "leaderboard"]);
    expect(received).toEqual([1, 2]);
    expect(sockets()).toHaveLength(1); // nothing was treated as a gap: no reconnect
  });

  it("ignores unknown or broken messages", () => {
    withEvents.start(0);
    latest().open();
    send({ type: "hello" });
    send({ nothing: true });
    latest().onmessage?.({ data: "not json" });
    expect(events).toEqual([]);
    expect(received).toEqual([]);
  });

  it("does not let chat hide a line that has stopped delivering balls", async () => {
    withEvents.start(0);
    latest().open();
    for (let t = 0; t < 4; t++) {
      await advance(3000);
      send({ type: "chat", id: t, matchId: "demo", userId: "u", name: "A", text: "x", createdAt: "2026-01-01T00:00:00Z" });
    }
    // 12 s with chat but no balls: the watchdog must still have asked the server about balls
    expect(httpCalls.length).toBeGreaterThan(0);
  });

  it("drops them during a simulated outage, like everything else", () => {
    withEvents.start(0);
    latest().open();
    withEvents.dropFor(10_000);
    send({ type: "chat", id: 1, matchId: "demo", userId: "u", name: "A", text: "x", createdAt: "2026-01-01T00:00:00Z" });
    expect(events).toEqual([]);
  });
});
