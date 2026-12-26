import type { IncomingMessage, Server } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { Ball } from "@/lib/cricket/types";
import { ballsSince, getMatch, toApiBall } from "../matches/repo";
import { setBallPublisher, setEventPublisher, setWatcherCounter } from "./publish";

const HEARTBEAT_MS = 30_000;
const MAX_BACKLOG_BYTES = 1_000_000; // a phone this far behind on LIVE balls is dropped; it reconnects and catches up
const BATCH = 500; // balls read from the database and sent per step of a replay
const REPLAY_STALL_MS = 30_000; // a replay step the phone has not taken in this long: drop it
const PRESENCE_DELAY_MS = 1_000; // joins and leaves within this window go out as one watcher count

interface Client {
  ws: WebSocket;
  matchId: string;
  lastSent: number; // the highest seq this fan has been sent
  catching: boolean; // true while we are replaying missed balls from the database
  waiting: Ball[]; // live balls that arrived during the replay
  alive: boolean;
  presence: boolean; // asked for the watcher count (`&presence=1`)
}

export interface Hub {
  close(): Promise<void>;
  connectionCount(): number;
}

type UpgradeFallback = (req: IncomingMessage, socket: Duplex, head: Buffer) => void;

function refuse(socket: Duplex, status: string, reason: string) {
  socket.write(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Type: text/plain\r\n\r\n${reason}`);
  socket.destroy();
}

// Attaches the live-score WebSocket at /ws to an HTTP server.
//   /ws?matchId=<id>&since=<seq>
// Balls are JSON messages { type: "ball", seq, ... }. Chat and leaderboard updates arrive as
// other message types ("chat", "leaderboard") without a seq. With `&presence=1` a connection also gets
// { type: "presence", watchers } whenever the number of fans watching changes (never sent otherwise).
// `since` is the last seq the fan already has; they get every later ball, in order, then live ones.
export function attachWebSocket(server: Server, otherUpgrades?: UpgradeFallback): Hub {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const byMatch = new Map<string, Set<Client>>();
  const presenceTimers = new Map<string, ReturnType<typeof setTimeout>>();

  // Someone joined or left: tell the fans who asked, once the moment has settled,
  // so 50 fans arriving together cost one message each instead of fifty.
  function schedulePresence(matchId: string): void {
    if (presenceTimers.has(matchId)) return;
    presenceTimers.set(
      matchId,
      setTimeout(() => {
        presenceTimers.delete(matchId);
        const clients = byMatch.get(matchId);
        if (!clients) return;
        const json = JSON.stringify({ type: "presence", matchId, watchers: clients.size });
        for (const c of clients) if (c.presence && c.ws.readyState === WebSocket.OPEN) c.ws.send(json);
      }, PRESENCE_DELAY_MS),
    );
  }

  function send(c: Client, seq: number, json: string): void {
    if (c.ws.readyState !== WebSocket.OPEN) return;
    if (c.ws.bufferedAmount > MAX_BACKLOG_BYTES) {
      c.ws.terminate();
      return;
    }
    c.ws.send(json);
    c.lastSent = seq;
  }

  // Sends one step of a replay and waits until the network has taken it. A slow phone is
  // therefore sent the next step only when it is ready, instead of being dropped for
  // falling behind. Resolves false if the fan is gone (or stalled for too long).
  function sendReplayStep(c: Client, rows: Ball[]): Promise<boolean> {
    return new Promise((resolve) => {
      if (c.ws.readyState !== WebSocket.OPEN) return resolve(false);
      const stalled = setTimeout(() => {
        c.ws.terminate();
        resolve(false);
      }, REPLAY_STALL_MS);
      rows.forEach((b, i) => {
        const last = i === rows.length - 1;
        // the callback of the last message runs once everything before it has been handed to the network
        c.ws.send(
          JSON.stringify(toApiBall(c.matchId, b)),
          last
            ? (err) => {
                clearTimeout(stalled);
                resolve(!err);
              }
            : undefined,
        );
        c.lastSent = b.seq;
      });
    });
  }

  // Brings one fan fully up to date, in order, with no gaps and no repeats.
  // Used when they first connect AND whenever we notice a ball was skipped.
  async function catchUp(c: Client): Promise<void> {
    if (c.catching) return;
    c.catching = true;
    try {
      for (;;) {
        // 1. everything stored after what they have, one step at a time.
        //    Stops the moment the fan is gone, so a dropped phone never leaves a replay running.
        for (;;) {
          if (c.ws.readyState !== WebSocket.OPEN) return;
          const rows = await ballsSince(c.matchId, c.lastSent, BATCH);
          if (rows.length > 0 && !(await sendReplayStep(c, rows))) return;
          if (rows.length < BATCH) break;
        }
        if (c.ws.readyState !== WebSocket.OPEN) return;

        // 2. balls that were published while we were busy. This part has no `await`,
        //    so nothing can slip in between "drain" and "stop catching up".
        c.waiting.sort((a, b) => a.seq - b.seq);
        let gap = false;
        for (const b of c.waiting) {
          if (b.seq <= c.lastSent) continue; // already sent from the database
          if (b.seq !== c.lastSent + 1) {
            gap = true;
            break;
          }
          send(c, b.seq, JSON.stringify(toApiBall(c.matchId, b)));
        }
        c.waiting = [];
        if (!gap) return;
      }
    } catch (err) {
      console.error("[ws] catch-up failed:", err);
      c.ws.terminate(); // the phone will reconnect and ask again
    } finally {
      c.catching = false;
    }
  }

  // A new ball was saved: send it to everyone watching that match.
  function publish(matchId: string, ball: Ball): void {
    const clients = byMatch.get(matchId);
    if (!clients || clients.size === 0) return;
    const json = JSON.stringify(toApiBall(matchId, ball)); // built once, sent to everyone
    for (const c of clients) {
      if (c.catching) c.waiting.push(ball);
      else if (ball.seq <= c.lastSent) continue;
      else if (ball.seq === c.lastSent + 1) send(c, ball.seq, json);
      else void catchUp(c); // a ball was skipped: fetch what is missing before going on
    }
  }

  // A chat message or leaderboard update: serialized once, sent to everyone watching the match.
  // These have no order to keep (unlike balls), so they go out straight away, even mid-replay.
  function publishEvent(matchId: string, event: object): void {
    const clients = byMatch.get(matchId);
    if (!clients || clients.size === 0) return;
    const json = JSON.stringify(event);
    for (const c of clients) {
      if (c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.ws.bufferedAmount > MAX_BACKLOG_BYTES) {
        c.ws.terminate();
        continue;
      }
      c.ws.send(json);
    }
  }

  server.on("upgrade", async (req, socket, head) => {
    let url: URL;
    try {
      url = new URL(req.url ?? "", "http://localhost");
    } catch {
      return refuse(socket, "400 Bad Request", "Bad URL");
    }

    if (url.pathname !== "/ws") {
      if (otherUpgrades) otherUpgrades(req, socket, head);
      else if (server.listenerCount("upgrade") <= 1) socket.destroy();
      return;
    }

    const matchId = url.searchParams.get("matchId") ?? "";
    const rawSince = url.searchParams.get("since");
    const since = rawSince === null || rawSince === "" ? 0 : Number(rawSince);
    if (!/^[a-z0-9_-]{1,40}$/i.test(matchId)) return refuse(socket, "400 Bad Request", "matchId is required");
    if (!Number.isInteger(since) || since < 0)
      return refuse(socket, "400 Bad Request", "since must be a whole number, 0 or more");

    try {
      if (!(await getMatch(matchId))) return refuse(socket, "404 Not Found", "Match not found");
    } catch {
      return refuse(socket, "503 Service Unavailable", "Try again shortly");
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const presence = url.searchParams.get("presence") === "1";
      const client: Client = { ws, matchId, lastSent: since, catching: false, waiting: [], alive: true, presence };

      // Register FIRST, so a ball bowled during the replay is queued instead of lost.
      let set = byMatch.get(matchId);
      if (!set) byMatch.set(matchId, (set = new Set()));
      set.add(client);
      schedulePresence(matchId);

      ws.on("pong", () => (client.alive = true));
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        set.delete(client);
        if (set.size === 0 && byMatch.get(matchId) === set) byMatch.delete(matchId);
        else schedulePresence(matchId);
      });

      void catchUp(client);
    });
  });

  // Drop connections that went silent (a phone that lost signal never says goodbye).
  const heartbeat = setInterval(() => {
    for (const clients of byMatch.values()) {
      for (const c of clients) {
        if (!c.alive) {
          c.ws.terminate();
          continue;
        }
        c.alive = false;
        c.ws.ping();
      }
    }
  }, HEARTBEAT_MS);

  setBallPublisher(publish);
  setEventPublisher(publishEvent);
  setWatcherCounter((matchId) => byMatch.get(matchId)?.size ?? 0);

  return {
    connectionCount: () => [...byMatch.values()].reduce((n, s) => n + s.size, 0),
    close: async () => {
      clearInterval(heartbeat);
      for (const t of presenceTimers.values()) clearTimeout(t);
      presenceTimers.clear();
      setBallPublisher(undefined);
      setEventPublisher(undefined);
      setWatcherCounter(undefined);
      for (const clients of byMatch.values()) for (const c of clients) c.ws.terminate();
      byMatch.clear();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
    },
  };
}
