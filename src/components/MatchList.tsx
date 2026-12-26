"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { apiFetch } from "@/lib/api";

interface MatchItem {
  id: string;
  teamA: string;
  teamB: string;
  status: string;
  score: { innings: number; battingTeam: string; runs: number; wickets: number; overs: string };
}

const REFRESH_MS = 5000;

export function MatchList() {
  const [matches, setMatches] = useState<MatchItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    function load() {
      apiFetch<{ matches: MatchItem[] }>("/api/matches")
        .then((res) => {
          if (cancelled) return;
          setMatches(res.matches);
          setError(null);
        })
        .catch((err) => {
          if (!cancelled) setError(err.message);
        })
        .finally(() => {
          if (!cancelled) timer = setTimeout(load, REFRESH_MS);
        });
    }
    load();

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [attempt]);

  return (
    <section className="card" aria-labelledby="matches-heading">
      <h2 id="matches-heading">Matches</h2>

      {error && matches === null && (
        <>
          <p className="alert" role="alert">
            {error}
          </p>
          <button type="button" className="btn" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </>
      )}

      {matches === null && !error && (
        <div className="skeleton" role="status" aria-label="Loading matches">
          <div className="skeleton-line wide" />
          <div className="skeleton-line" />
        </div>
      )}

      {matches?.length === 0 && <p className="muted">No matches right now. Check back soon.</p>}

      {matches && matches.length > 0 && (
        <ul className="match-list">
          {matches.map((m) => (
            <li key={m.id}>
              <Link href={`/match/${m.id}`} className="match-link">
                <span className="ml-main">
                  <span className="ml-title">
                    {m.teamA} <span className="vs">vs</span> {m.teamB}
                  </span>
                  <span className="ml-score">
                    <strong>
                      {m.score.battingTeam} {m.score.runs}/{m.score.wickets}
                    </strong>{" "}
                    <span className="muted">({m.score.overs} ov)</span>
                  </span>
                </span>
                <span className="ml-side">
                  {m.status === "live" ? (
                    <span className="live-pill live-pill-light">
                      <span className="live-dot" aria-hidden="true" />
                      Live
                    </span>
                  ) : (
                    <span className="badge badge-fan">{m.status}</span>
                  )}
                  <span className="ml-go" aria-hidden="true">
                    Watch →
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
