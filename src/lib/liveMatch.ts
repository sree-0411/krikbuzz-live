import type { Ball } from "./cricket/types";
import type { LiveEvent } from "./events";

export type LiveBall = Ball & { type: "ball"; matchId: string };
export type LiveStatus = "connecting" | "live" | "reconnecting";

const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 8000;
const CHECK_MS = 3000; // how often we look at the connection's health
const SILENCE_MS = 10_000; // no ball for this long: double-check over HTTP that the line is not dead
const CONNECT_TIMEOUT_MS = 8000; // a connection attempt that has not opened by now is abandoned
const FIRST_BALL_WAIT_MS = 1500; // after reconnecting, how long we wait for the replay to start
const QUIET_MS = 800; // the replay is over once no ball has arrived for this long

interface Options {
  matchId: string;
  onBalls: (balls: LiveBall[]) => void;
  // `caughtUp` is how many balls were missed during an outage, reported once things settle
  onStatus: (status: LiveStatus, caughtUp?: number) => void;
  // chat messages (and removals), leaderboard updates and improved commentary (anything on the line that is not a ball)
  onEvent?: (event: LiveEvent) => void;
  presence?: boolean; // also ask for the "how many are watching" count
}

// Keeps a phone connected to a match.
//  - Remembers the last seq it has. Every (re)connect says "my last ball was N", and the server
//    sends everything after N, in order, before any live ball.
//  - If a ball ever arrives out of order (a gap), it reconnects to fill the gap instead of guessing.
//  - Watchdog: a connection can die silently (a tunnel, a router that vanished) and the browser may
//    take minutes to notice. If no ball has come for 10 seconds, it asks over plain HTTP. If that
//    fails, or finds balls the live line never delivered, it throws the connection away and reconnects.
//  - While the live line is down, the same check keeps asking over HTTP as a backup.
//  - Retries wait a little longer each time, with a random bit added, so thousands of phones
//    do not all come back at the same instant.
export class LiveMatchConnection {
  private ws: WebSocket | null = null;
  private stopped = true;
  private lastSeq = 0;
  private attempt = 0;
  private everConnected = false;
  private blockedUntil = 0;
  private lastActivityAt = 0;
  private seqAtOutage: number | null = null; // the last ball we had when the connection was lost
  private reportTimer?: ReturnType<typeof setTimeout>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private connectTimer?: ReturnType<typeof setTimeout>;
  private checkTimer?: ReturnType<typeof setInterval>;

  constructor(private o: Options) {}

  start(lastSeq: number): void {
    this.lastSeq = lastSeq;
    this.stopped = false;
    this.o.onStatus("connecting");
    this.checkTimer = setInterval(() => void this.check(), CHECK_MS);
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.reportTimer);
    clearTimeout(this.connectTimer);
    clearInterval(this.checkTimer);
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  // Demo and testing: cut the connection for a while (nothing gets through), then let it recover.
  dropFor(ms: number): void {
    this.blockedUntil = Date.now() + ms;
    this.ws?.close();
  }

  private get blocked(): boolean {
    return Date.now() < this.blockedUntil;
  }

  private connect(): void {
    if (this.stopped) return;
    if (this.blocked) return this.scheduleRetry(this.blockedUntil - Date.now() + 50);

    const proto = location.protocol === "https:" ? "wss" : "ws";
    const url = `${proto}://${location.host}/ws?matchId=${encodeURIComponent(this.o.matchId)}&since=${this.lastSeq}${this.o.presence ? "&presence=1" : ""}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    // On a dead network an attempt can hang for ages, so give up on it ourselves.
    clearTimeout(this.connectTimer);
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && ws.readyState !== WebSocket.OPEN) this.abandon(ws);
    }, CONNECT_TIMEOUT_MS);

    ws.onopen = () => {
      clearTimeout(this.connectTimer);
      this.attempt = 0;
      this.lastActivityAt = Date.now();
      this.everConnected = true;
      this.o.onStatus("live");
      // Coming back from an outage: once the replay has settled, report how many balls were missed.
      if (this.seqAtOutage !== null) this.armReport(FIRST_BALL_WAIT_MS);
    };

    ws.onmessage = (event) => {
      if (this.blocked) return;
      let msg: { type?: string; seq?: unknown };
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (msg.type && ["chat", "leaderboard", "commentary", "chat_deleted", "presence"].includes(msg.type)) {
        // Deliberately NOT counted as activity: the watchdog watches for balls going quiet.
        this.o.onEvent?.(msg as LiveEvent);
        return;
      }
      if (msg.type !== "ball" || typeof msg.seq !== "number") return;
      this.lastActivityAt = Date.now();
      this.receive([msg as LiveBall], true);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return; // an old connection we already replaced
      clearTimeout(this.connectTimer);
      this.ws = null;
      if (this.stopped) return;
      this.markOutage();
      this.o.onStatus("reconnecting");
      this.scheduleRetry();
    };

    ws.onerror = () => ws.close();
  }

  // Throw a connection away without waiting for it to say goodbye (a dead one never will).
  private abandon(ws: WebSocket): void {
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try {
      ws.close();
    } catch {
      // already gone
    }
    clearTimeout(this.connectTimer);
    if (this.ws === ws) this.ws = null;
    if (this.stopped) return;
    this.markOutage();
    this.o.onStatus("reconnecting");
    this.scheduleRetry();
  }

  // Remember where we were when the line went down (only the first time in a row).
  private markOutage(): void {
    clearTimeout(this.reportTimer);
    if (this.seqAtOutage === null) this.seqAtOutage = this.lastSeq;
  }

  // After the replay has gone quiet, say how many balls we missed in total. That counts balls
  // filled in by the HTTP backup while offline AND balls replayed by the server on reconnect.
  private armReport(wait: number): void {
    clearTimeout(this.reportTimer);
    this.reportTimer = setTimeout(() => {
      const from = this.seqAtOutage;
      this.seqAtOutage = null;
      if (from === null) return;
      const missed = this.lastSeq - from;
      if (missed > 0) this.o.onStatus("live", missed);
    }, wait);
  }

  private scheduleRetry(wait?: number): void {
    clearTimeout(this.retryTimer);
    const backoff = Math.min(RETRY_BASE_MS * 2 ** this.attempt, RETRY_MAX_MS);
    this.attempt += 1;
    const delay = wait ?? backoff + Math.random() * 500;
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  // Accepts balls only if they continue exactly from the last one we have.
  private receive(balls: LiveBall[], viaSocket: boolean): LiveBall[] {
    const fresh: LiveBall[] = [];
    for (const ball of balls) {
      if (ball.seq <= this.lastSeq) continue; // already have it
      if (ball.seq !== this.lastSeq + 1) {
        // A ball was skipped. Reconnect so the server fills the hole, in order.
        if (viaSocket && this.ws) this.abandon(this.ws);
        break;
      }
      this.lastSeq = ball.seq;
      fresh.push(ball);
    }
    if (fresh.length === 0) return fresh;
    if (this.seqAtOutage !== null && this.ws?.readyState === WebSocket.OPEN) this.armReport(QUIET_MS);
    this.o.onBalls(fresh);
    return fresh;
  }

  // Runs every few seconds. Costs nothing while balls are flowing.
  private async check(): Promise<void> {
    if (this.stopped || this.blocked) return;
    const socket = this.ws;
    const open = socket?.readyState === WebSocket.OPEN;
    if (open && Date.now() - this.lastActivityAt < SILENCE_MS) return; // healthy

    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(this.o.matchId)}/balls?since=${this.lastSeq}`);
      if (this.stopped || this.blocked) return;
      if (!res.ok) return; // the server had a hiccup, not necessarily the connection
      const { balls } = (await res.json()) as { balls: LiveBall[] };
      const fresh = this.receive(balls, false);
      if (open && this.ws === socket) {
        if (fresh.length > 0)
          this.abandon(socket!); // balls existed that the live line never delivered: it is stale
        else this.lastActivityAt = Date.now(); // genuinely quiet (between overs): look again later
      }
    } catch {
      // Could not even reach the server. If we think we are connected, we are not.
      if (open && this.ws === socket && !this.stopped) this.abandon(socket!);
    }
  }
}
