"use client";

import type { LeaderboardEntry } from "@/lib/events";
import { useAuth } from "./AuthProvider";

// Fans ranked by prediction points. `entries` is null until the first load.
export function LeaderboardPanel({ entries, error }: { entries: LeaderboardEntry[] | null; error: string | null }) {
  const { user } = useAuth();

  return (
    <section className="card" aria-labelledby="board-heading">
      <h2 id="board-heading">Leaderboard</h2>
      {error ? (
        <p className="alert" role="alert">{error}</p>
      ) : entries === null ? (
        <div className="skeleton" role="status" aria-label="Loading the leaderboard">
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <span className="sr-only">Loading the leaderboard…</span>
        </div>
      ) : entries.length === 0 ? (
        <p className="muted">No predictions yet. Guess the next over and be the first on the board.</p>
      ) : (
        <table className="board">
          <caption className="sr-only">Fans ranked by prediction points</caption>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Fan</th>
              <th scope="col" className="num">Points</th>
            </tr>
          </thead>
          <tbody>
            {entries.slice(0, 10).map((e) => (
              <tr key={e.userId} className={e.userId === user?.id ? "me" : undefined}>
                <td>{e.rank}</td>
                <td>
                  {e.name}
                  {e.userId === user?.id && <span className="muted small"> (you)</span>}
                </td>
                <td className="num">{e.points}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
