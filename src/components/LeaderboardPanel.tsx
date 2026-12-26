"use client";

import type { LeaderboardEntry } from "@/lib/events";
import { useAuth } from "./AuthProvider";

const SHOWN = 10;

// Fans ranked by prediction points. `entries` is null until the first load.
// The top three get medal colours; a fan outside the top ten still sees their own row underneath.
export function LeaderboardPanel({ entries, error }: { entries: LeaderboardEntry[] | null; error: string | null }) {
  const { user } = useAuth();
  const top = entries?.slice(0, SHOWN) ?? [];
  const me = entries && user ? entries.slice(SHOWN).find((e) => e.userId === user.id) : undefined;

  return (
    <section className="card play-card" aria-labelledby="board-heading">
      <div className="card-head">
        <h2 id="board-heading">Leaderboard</h2>
        {entries && entries.length > 0 && (
          <span className="over-tag">
            {entries.length} fan{entries.length === 1 ? "" : "s"}
          </span>
        )}
      </div>
      {error ? (
        <p className="alert" role="alert">
          {error}
        </p>
      ) : entries === null ? (
        <div className="skeleton" role="status" aria-label="Loading the leaderboard">
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <span className="sr-only">Loading the leaderboard…</span>
        </div>
      ) : entries.length === 0 ? (
        <p className="muted">No predictions yet. Guess the next over and be the first on the board.</p>
      ) : (
        <ol className="board" aria-label="Fans ranked by prediction points">
          {[...top, ...(me ? [me] : [])].map((e, i) => (
            <li
              key={e.userId}
              className={`${e.userId === user?.id ? "me" : ""}${me && i === top.length ? " board-gap" : ""}`}
            >
              <span className={`rank${e.rank <= 3 ? ` rank-${e.rank}` : ""}`}>{e.rank}</span>
              <span className="board-name">
                {e.name}
                {e.userId === user?.id && <span className="you"> you</span>}
              </span>
              <span className="board-pts">
                {e.points}
                <span className="sr-only"> points</span>
              </span>
            </li>
          ))}
        </ol>
      )}
      <p className="card-foot muted small">Exact bucket +10, one bucket away +3. Updated the moment each over ends.</p>
    </section>
  );
}
