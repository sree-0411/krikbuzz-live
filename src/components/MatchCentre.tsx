"use client";

import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import { computeScoreboard, ballLabel, ballSpoken } from "@/lib/cricket/scoreboard";
import { mergeBalls } from "@/lib/cricket/merge";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import type { ChatMessage, LeaderboardEntry } from "@/lib/events";
import { LiveMatchConnection, type LiveStatus } from "@/lib/liveMatch";
import { useOnline } from "@/lib/useOnline";
import { AskBox } from "./AskBox";
import { ChatPanel } from "./ChatPanel";
import { LeaderboardPanel } from "./LeaderboardPanel";
import { PredictionsPanel } from "./PredictionsPanel";
import { SimulatePanel } from "./SimulatePanel";
import { SummaryPanel } from "./SummaryPanel";
import { Spinner } from "./ui/Spinner";

type ApiBall = Ball & { type: "ball"; matchId: string };
type MatchMeta = MatchInfo & { status: string };
interface Snapshot {
  match: MatchMeta;
  balls: ApiBall[];
  lastSeq: number;
}

const FEED_SIZE = 30;
const NOTICE_MS = 4000; // how long the "back online" message stays
const CHAT_KEPT = 100; // messages kept on screen

// Adds messages to the chat without duplicates (a message can arrive both live and from the history).
function mergeChat(current: ChatMessage[], incoming: ChatMessage[]): ChatMessage[] {
  const byId = new Map(current.map((m) => [m.id, m]));
  for (const m of incoming) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => a.id - b.id).slice(-CHAT_KEPT);
}

export function MatchCentre({ id }: { id: string }) {
  const [data, setData] = useState<{ match: MatchMeta; balls: ApiBall[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [caughtUp, setCaughtUp] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0); // bump to try loading again
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[] | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [boardVersion, setBoardVersion] = useState(0); // bumps whenever new standings arrive
  const [chat, setChat] = useState<ChatMessage[] | null>(null);
  const online = useOnline();
  const connection = useRef<LiveMatchConnection | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    let cancelled = false;

    // 1. load the match once (scoreboard + recent balls + the last seq)
    // 2. open the live line, telling the server "my last ball was <lastSeq>"
    apiFetch<Snapshot>(`/api/matches/${id}`)
      .then((snap) => {
        if (cancelled) return;
        setData({ match: snap.match, balls: snap.balls });
        setLoadError(null);

        const live = new LiveMatchConnection({
          matchId: id,
          onBalls: (balls) => setData((d) => (d ? { ...d, balls: mergeBalls(d.balls, balls) } : d)),
          onEvent: (event) => {
            if (event.type === "chat") setChat((list) => mergeChat(list ?? [], [event]));
            else if (event.type === "chat_deleted") setChat((list) => list?.filter((m) => m.id !== event.id) ?? list);
            else if (event.type === "commentary") {
              // the AI's nicer line for a ball we already show
              setData((d) =>
                d ? { ...d, balls: d.balls.map((b) => (b.seq === event.seq ? { ...b, commentary: event.commentary } : b)) } : d,
              );
            } else {
              setLeaderboard(event.leaderboard);
              setBoardVersion((v) => v + 1); // the fan's own guesses get their points
            }
          },
          onStatus: (next, missed) => {
            setStatus(next);
            if (missed) {
              setCaughtUp(missed);
              clearTimeout(noticeTimer.current);
              noticeTimer.current = setTimeout(() => setCaughtUp(null), NOTICE_MS); // then it disappears
            } else if (next !== "live") {
              clearTimeout(noticeTimer.current);
              setCaughtUp(null);
            }
          },
        });
        connection.current = live;
        live.start(snap.lastSeq);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(
          err instanceof ApiClientError && err.status === 404 ? "We could not find this match." : err.message,
        );
      });

    return () => {
      cancelled = true;
      clearTimeout(noticeTimer.current);
      connection.current?.stop();
      connection.current = null;
    };
  }, [id, attempt]);

  // The leaderboard: loaded once, then kept fresh by "leaderboard" messages on the live line.
  useEffect(() => {
    let cancelled = false;
    apiFetch<{ leaderboard: LeaderboardEntry[] }>(`/api/matches/${id}/leaderboard`)
      .then((r) => {
        if (cancelled) return;
        setLeaderboard(r.leaderboard);
        setBoardError(null);
      })
      .catch((err) => {
        if (!cancelled) setBoardError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  // Chat history: loaded when the line opens, and again after every reconnect so that
  // messages sent while this phone was offline are filled in (duplicates are merged by id).
  useEffect(() => {
    if (status !== "live") return;
    let cancelled = false;
    apiFetch<{ messages: ChatMessage[] }>(`/api/matches/${id}/chat`)
      .then((r) => {
        if (!cancelled) setChat((list) => mergeChat(list ?? [], r.messages));
      })
      .catch(() => {
        if (!cancelled) setChat((list) => list ?? []);
      });
    return () => {
      cancelled = true;
    };
  }, [id, status]);

  // Show balls an admin just bowled straight away. The live line delivers them too,
  // and duplicates are merged away by seq.
  function showBowled(newBalls: ApiBall[]) {
    if (newBalls.length > 0) setData((d) => (d ? { ...d, balls: mergeBalls(d.balls, newBalls) } : d));
  }

  if (loadError) {
    return (
      <div className="card">
        <p className="alert" role="alert">
          {loadError}
        </p>
        <button
          type="button"
          className="btn"
          onClick={() => {
            setLoadError(null);
            setAttempt((n) => n + 1);
          }}
        >
          Try again
        </button>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="card">
        <Spinner label="Loading the match…" />
        <div className="skeleton" aria-hidden="true">
          <div className="skeleton-line wide" />
          <div className="skeleton-line" />
          <div className="skeleton-line" />
        </div>
      </div>
    );
  }

  const { match, balls } = data;
  const sb = computeScoreboard(match, balls);
  const inningsBalls = balls.filter((b) => b.innings === sb.innings);
  const lastBall = inningsBalls.at(-1);
  const thisOver = lastBall ? inningsBalls.filter((b) => b.over === lastBall.over) : [];
  const feed = inningsBalls.slice(-FEED_SIZE).reverse();

  return (
    <>
      {!online && (
        <p className="alert" role="status">
          You are offline. Showing the last saved scorecard; it updates by itself when you are back online.
        </p>
      )}
      {online && status === "reconnecting" && (
        <p className="alert" role="status">
          Connection lost. Reconnecting… we will fill in every ball you missed.
        </p>
      )}
      {caughtUp !== null && status === "live" && (
        <p className="notice" role="status">
          Back online. Filled in {caughtUp} missed {caughtUp === 1 ? "ball" : "balls"}.
        </p>
      )}

      <section className="card" aria-labelledby="score-heading">
        <div className="match-head">
          <h1 id="score-heading">
            {match.teamA} vs {match.teamB}
          </h1>
          <span className="badges">
            <span className={`badge ${online && status === "live" ? "badge-ok" : "badge-wait"}`}>
              {!online ? "Offline" : status === "live" ? "Connected" : status === "connecting" ? "Connecting…" : "Reconnecting…"}
            </span>
            <span className={`badge ${match.status === "live" ? "badge-live" : "badge-fan"}`}>{match.status}</span>
          </span>
        </div>

        {sb.previous && (
          <p className="muted small">
            {sb.previous.team}: {sb.previous.runs}/{sb.previous.wickets} ({sb.previous.overs} ov)
          </p>
        )}

        {balls.length === 0 ? (
          <p className="muted">Waiting for the first ball…</p>
        ) : (
          <>
            <p className="score">
              <span className="team">{sb.battingTeam}</span> {sb.runs}/{sb.wickets}
              <span className="overs"> ({sb.overs} ov)</span>
            </p>
            <p className="muted">
              Run rate <strong>{sb.runRate.toFixed(2)}</strong>
              {sb.target !== null && (
                <>
                  {" · "}
                  {sb.runsNeeded === 0 ? (
                    <strong>Target reached</strong>
                  ) : (
                    <>
                      Need <strong>{sb.runsNeeded}</strong> from <strong>{sb.ballsRemaining}</strong> balls
                      {sb.requiredRate !== null && <> (required {sb.requiredRate.toFixed(2)})</>}
                    </>
                  )}
                </>
              )}
            </p>
            {sb.finished ? (
              <p className="notice">Innings complete. The next one starts in a moment.</p>
            ) : (
              <p className="small">
                <strong>{sb.striker}*</strong>, {sb.nonStriker} · bowling: {sb.bowler}
              </p>
            )}
          </>
        )}
      </section>

      {lastBall && (
        <section className="card" aria-labelledby="over-heading">
          <h2 id="over-heading">This over (over {lastBall.over + 1})</h2>
          <ol className="chips" aria-label="Balls this over">
            {thisOver.map((b) => (
              <li key={b.seq} className={`chip ${chipClass(b)}`}>
                <span aria-hidden="true">{ballLabel(b)}</span>
                <span className="sr-only">{ballSpoken(b)}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <PredictionsPanel match={match} balls={balls} refreshKey={boardVersion} />
      <LeaderboardPanel entries={leaderboard} error={boardError} />

      <section className="card" aria-labelledby="feed-heading">
        <h2 id="feed-heading">Ball by ball</h2>
        {feed.length === 0 ? (
          <p className="muted">No balls yet. They will appear here the moment they are bowled.</p>
        ) : (
          <ul className="feed">
            {feed.map((b) => (
              <li key={b.seq}>
                <span className="ball-no">
                  {b.over}.{b.ballInOver}
                </span>
                <span className={`chip ${chipClass(b)}`}>
                  <span aria-hidden="true">{ballLabel(b)}</span>
                  <span className="sr-only">{ballSpoken(b)}</span>
                </span>
                <span>
                  {b.bowler} to {b.batsman}
                  {b.isWicket && b.wicketKind ? `, OUT (${b.wicketKind})` : ""}
                  {b.commentary && <span className="commentary">{b.commentary}</span>}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <SummaryPanel matchId={match.id} refreshKey={`${sb.innings}:${sb.finished}`} />
      <AskBox matchId={match.id} />

      <ChatPanel
        matchId={match.id}
        messages={chat}
        onSent={(message) => setChat((list) => mergeChat(list ?? [], [message]))}
      />

      <SimulatePanel
        matchId={match.id}
        onBowled={showBowled}
        onDrop={(ms) => connection.current?.dropFor(ms)}
      />
    </>
  );
}

function chipClass(b: Ball): string {
  if (b.isWicket) return "chip-wicket";
  if (b.runs === 6) return "chip-six";
  if (b.runs === 4) return "chip-four";
  if (b.extraType) return "chip-extra";
  return "";
}
