"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import { BUCKETS, nextOpenOver, type Bucket } from "@/lib/predictions";
import { useAuth } from "./AuthProvider";

const NOTICE_MS = 2000; // how long the "Locked in" message stays

interface Prediction {
  innings: number;
  over: number;
  bucket: Bucket;
  points: number | null;
  createdAt: string;
}

// The mini game: guess the runs in the next over. The server decides what is open;
// this panel only mirrors the same rule so the right buttons show up.
export function PredictionsPanel({
  match,
  balls,
  refreshKey,
}: {
  match: MatchInfo & { status: string };
  balls: Ball[];
  refreshKey: number; // changes whenever the leaderboard changes, so points get refreshed
}) {
  const { user, token } = useAuth();
  const [mine, setMine] = useState<Prediction[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Bucket | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  // stop the timer if the panel goes away
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    apiFetch<{ predictions: Prediction[] }>(`/api/matches/${match.id}/predictions`, { token })
      .then((r) => {
        if (cancelled) return;
        setMine(r.predictions);
        setLoadError(null);
      })
      .catch((err) => {
        if (!cancelled) setLoadError(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [match.id, token, refreshKey]);

  const open = match.status === "live" ? nextOpenOver(match, balls) : null;
  const already = open && mine?.find((p) => p.innings === open.innings && p.over === open.over);

  async function guess(bucket: Bucket) {
    if (!open) return;
    setBusy(bucket);
    clearTimeout(noticeTimer.current);
    setMessage(null);
    try {
      const { prediction } = await apiFetch<{ prediction: Prediction }>(`/api/matches/${match.id}/predictions`, {
        body: { innings: open.innings, over: open.over, bucket },
        token,
      });
      setMine((list) => [prediction, ...(list ?? [])]);
      setMessage({ kind: "ok", text: `Locked in: over ${open.over + 1}, ${bucket} runs.` });
      noticeTimer.current = setTimeout(() => setMessage(null), NOTICE_MS); // then it disappears (errors stay)
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiClientError ? err.message : "Could not save your guess" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card" aria-labelledby="predict-heading">
      <h2 id="predict-heading">Predict the next over</h2>

      {!user ? (
        <p className="muted">
          <Link href="/login">Log in</Link> or <Link href="/signup">sign up</Link> to guess how many runs the next over
          will bring. Right bucket: 10 points. Next bucket along: 3.
        </p>
      ) : !open ? (
        <p className="muted">
          {match.status !== "live"
            ? "This match is not live, so predictions are closed."
            : "Predictions open again when the next over can still be guessed (the next innings, if this is the last over)."}
        </p>
      ) : already ? (
        <p>
          You picked <strong>{already.bucket}</strong> runs for over {open.over + 1}. Good luck! The result comes when the
          over ends.
        </p>
      ) : (
        <>
          <p className="muted small">
            How many runs will come in <strong>over {open.over + 1}</strong>? Locked the moment its first ball is bowled.
          </p>
          <div className="actions" role="group" aria-label={`Runs in over ${open.over + 1}`}>
            {BUCKETS.map((b) => (
              <button key={b} type="button" className="btn btn-accent" disabled={busy !== null} onClick={() => guess(b)}>
                {busy === b ? "Saving…" : `${b} runs`}
              </button>
            ))}
          </div>
        </>
      )}

      <div aria-live="polite">
        {message && (
          <p className={message.kind === "ok" ? "notice" : "alert"} role={message.kind === "ok" ? "status" : "alert"}>
            {message.text}
          </p>
        )}
      </div>
      {loadError && <p className="alert" role="alert">{loadError}</p>}

      {user && mine && mine.length > 0 && (
        <>
          <h3 className="sub-heading">Your guesses</h3>
          <ul className="guesses">
            {mine.slice(0, 5).map((p) => (
              <li key={`${p.innings}-${p.over}`}>
                <span>
                  Over {p.over + 1}
                  {p.innings > 1 && <span className="muted small"> (innings {p.innings})</span>}: <strong>{p.bucket}</strong>
                </span>
                <span className={p.points === null ? "muted" : p.points > 0 ? "pts pts-win" : "pts"}>
                  {p.points === null ? "waiting" : `+${p.points} pts`}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
