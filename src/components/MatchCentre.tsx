"use client";

import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import { computeScoreboard, ballLabel } from "@/lib/cricket/scoreboard";
import { mergeBalls } from "@/lib/cricket/merge";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import { SimulatePanel } from "./SimulatePanel";

type ApiBall = Ball & { type: "ball"; matchId: string };
type MatchMeta = MatchInfo & { status: string };
interface Snapshot {
  match: MatchMeta;
  balls: ApiBall[];
  lastSeq: number;
}

const POLL_MS = 2000;
const FEED_SIZE = 30;

export function MatchCentre({ id }: { id: string }) {
  const [data, setData] = useState<{ match: MatchMeta; balls: ApiBall[] } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [attempt, setAttempt] = useState(0); // bump to try loading again
  const lastSeq = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    // After the first load we keep asking "any balls after the last one I have?".
    // If the network drops, the next successful ask returns every ball that was missed.
    function poll() {
      timer = setTimeout(async () => {
        try {
          const { balls } = await apiFetch<{ balls: ApiBall[] }>(`/api/matches/${id}/balls?since=${lastSeq.current}`);
          if (cancelled) return;
          if (balls.length > 0) {
            lastSeq.current = balls[balls.length - 1].seq;
            setData((d) => (d ? { ...d, balls: mergeBalls(d.balls, balls) } : d));
          }
          setOffline(false);
        } catch {
          if (!cancelled) setOffline(true);
        }
        if (!cancelled) poll();
      }, POLL_MS);
    }

    apiFetch<Snapshot>(`/api/matches/${id}`)
      .then((snap) => {
        if (cancelled) return;
        lastSeq.current = snap.lastSeq;
        setData({ match: snap.match, balls: snap.balls });
        setLoadError(null);
        poll();
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(
          err instanceof ApiClientError && err.status === 404 ? "We could not find this match." : err.message,
        );
      });

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [id, attempt]);

  // Show balls an admin just bowled straight away. We do NOT move lastSeq here: the polling
  // fetches them again (and anything the timer bowled in between), and duplicates are merged away.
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
      <div className="card skeleton" role="status" aria-label="Loading the match">
        <div className="skeleton-line wide" />
        <div className="skeleton-line" />
        <div className="skeleton-line" />
        <span className="sr-only">Loading the match…</span>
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
      {offline && (
        <p className="alert" role="status">
          Connection lost. Reconnecting… we will fill in any balls you missed.
        </p>
      )}

      <section className="card" aria-labelledby="score-heading">
        <div className="match-head">
          <h1 id="score-heading">
            {match.teamA} vs {match.teamB}
          </h1>
          <span className={`badge ${match.status === "live" ? "badge-live" : "badge-fan"}`}>{match.status}</span>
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
                {ballLabel(b)}
              </li>
            ))}
          </ol>
        </section>
      )}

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
                <span className={`chip ${chipClass(b)}`}>{ballLabel(b)}</span>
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

      <SimulatePanel matchId={match.id} onBowled={showBowled} />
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
