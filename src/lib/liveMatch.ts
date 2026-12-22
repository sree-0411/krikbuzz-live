import type { Ball } from "./cricket/types";

export type LiveBall = Ball & { type: "ball"; matchId: string };
export type LiveStatus = "connecting" | "live" | "reconnecting";

const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 8000;
const POLL_MS = 3000;
const BURST_MS = 600; // balls arriving this soon after (re)connecting are the "missed" ones

interface Options {
  matchId: string;
  onBalls: (balls: LiveBall[]) => void;
  // `caughtUp` is how many missed balls were filled in right after a reconnect
  onStatus: (status: LiveStatus, caughtUp?: number) => void;
}

// Keeps a phone connected to a match.
//  - Remembers the last seq it has. Every (re)connect says "my last ball was N", and the server
//    sends everything after N, in order, before any live ball.
//  - If a ball ever arrives out of order (a gap), it reconnects to fill the gap instead of guessing.
//  - While the live line is down, it also asks over plain HTTP every few seconds, as a backup.
//  - Retries wait a little longer each time, with a random bit added, so thousands of phones
//    do not all come back at the same instant.
export class LiveMatchConnection {
  private ws: WebSocket | null = null;
  private stopped = true;
  private lastSeq = 0;
  private attempt = 0;
  private everConnected = false;
  private blockedUntil = 0;
  private burstCount = 0;
  private burstTimer?: ReturnType<typeof setTimeout>;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private pollTimer?: ReturnType<typeof setInterval>;

  constructor(private o: Options) {}

  start(lastSeq: number): void {
    this.lastSeq = lastSeq;
    this.stopped = false;
    this.o.onStatus("connecting");
    this.pollTimer = setInterval(() => void this.poll(), POLL_MS);
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.burstTimer);
    clearInterval(this.pollTimer);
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
    const url = `${proto}://${location.host}/ws?matchId=${encodeURIComponent(this.o.matchId)}&since=${this.lastSeq}`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      this.attempt = 0;
      const reconnect = this.everConnected;
      this.everConnected = true;
      this.burstCount = 0;
      this.o.onStatus("live");
      clearTimeout(this.burstTimer);
      if (reconnect) {
        this.burstTimer = setTimeout(() => {
          if (this.burstCount > 0) this.o.onStatus("live", this.burstCount);
        }, BURST_MS);
      }
    };

    ws.onmessage = (event) => {
      if (this.blocked) return;
      let ball: LiveBall;
      try {
        ball = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (ball.type !== "ball" || typeof ball.seq !== "number") return;
      this.receive([ball], true);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return; // an old connection we already replaced
      this.ws = null;
      if (this.stopped) return;
      this.o.onStatus("reconnecting");
      this.scheduleRetry();
    };

    ws.onerror = () => ws.close();
  }

  private scheduleRetry(wait?: number): void {
    clearTimeout(this.retryTimer);
    const backoff = Math.min(RETRY_BASE_MS * 2 ** this.attempt, RETRY_MAX_MS);
    this.attempt += 1;
    const delay = wait ?? backoff + Math.random() * 500;
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  // Accepts balls only if they continue exactly from the last one we have.
  private receive(balls: LiveBall[], viaSocket: boolean): void {
    const fresh: LiveBall[] = [];
    for (const ball of balls) {
      if (ball.seq <= this.lastSeq) continue; // already have it
      if (ball.seq !== this.lastSeq + 1) {
        // A ball was skipped. Reconnect so the server fills the hole, in order.
        if (viaSocket) this.ws?.close();
        break;
      }
      this.lastSeq = ball.seq;
      fresh.push(ball);
    }
    if (fresh.length === 0) return;
    this.burstCount += fresh.length;
    this.o.onBalls(fresh);
  }

  // Backup: while the live line is down, ask for anything new over plain HTTP.
  private async poll(): Promise<void> {
    if (this.stopped || this.blocked || this.ws?.readyState === WebSocket.OPEN) return;
    try {
      const res = await fetch(`/api/matches/${encodeURIComponent(this.o.matchId)}/balls?since=${this.lastSeq}`);
      if (!res.ok) return;
      const { balls } = (await res.json()) as { balls: LiveBall[] };
      if (!this.stopped && !this.blocked) this.receive(balls, false);
    } catch {
      // still offline: the next tick tries again
    }
  }
}
