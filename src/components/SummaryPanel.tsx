"use client";

import { useEffect, useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";

interface Summary {
  innings: number;
  team: string;
  runs: number;
  wickets: number;
  overs: string;
  result: string | null;
  highlights: string[];
  text: string;
  source: "ai" | "template";
}

// The recap of the most recent finished innings, with three highlights.
// `refreshKey` changes when an innings starts or ends, so the card follows the match.
export function SummaryPanel({ matchId, refreshKey }: { matchId: string; refreshKey: string }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [state, setState] = useState<"loading" | "none" | "error" | "ready">("loading");
  const [message, setMessage] = useState("");

  useEffect(() => {
    let cancelled = false;
    apiFetch<{ summary: Summary }>(`/api/matches/${matchId}/summary`)
      .then((r) => {
        if (cancelled) return;
        setSummary(r.summary);
        setState("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        // 404 or 409 just means no innings has finished yet
        if (err instanceof ApiClientError && (err.status === 404 || err.status === 409)) setState("none");
        else {
          setMessage(err.message);
          setState("error");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [matchId, refreshKey]);

  return (
    <section className="card" aria-labelledby="summary-heading">
      <h2 id="summary-heading">Last innings summary</h2>
      {state === "loading" && (
        <div className="skeleton" role="status" aria-label="Loading the summary">
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <span className="sr-only">Loading the summary…</span>
        </div>
      )}
      {state === "none" && <p className="muted">The summary appears here as soon as an innings finishes.</p>}
      {state === "error" && <p className="alert" role="alert">{message}</p>}
      {state === "ready" && summary && (
        <>
          <p>
            <strong>
              {summary.team} {summary.runs}/{summary.wickets}
            </strong>{" "}
            <span className="muted">({summary.overs} ov)</span>
            {summary.source === "ai" && <span className="badge badge-fan"> AI recap</span>}
          </p>
          {summary.result && <p className="muted small">They {summary.result}.</p>}
          <ul className="highlights">
            {summary.highlights.map((h) => (
              <li key={h}>{h}</li>
            ))}
          </ul>
          <p className="muted">{summary.text}</p>
        </>
      )}
    </section>
  );
}
