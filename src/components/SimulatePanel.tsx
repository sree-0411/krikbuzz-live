"use client";

import { useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import { ballLabel } from "@/lib/cricket/scoreboard";
import type { Ball } from "@/lib/cricket/types";
import { useAuth } from "./AuthProvider";

type ApiBall = Ball & { type: "ball"; matchId: string };

const OPTIONS = [
  { count: 1, label: "Bowl 1 ball" },
  { count: 6, label: "Bowl 6 balls" },
  { count: 30, label: "Bowl 30 balls" },
];

// Admin-only control that makes the match bowl right now. The server checks the role itself,
// this panel is just hidden from everyone else.
export function SimulatePanel({
  matchId,
  onBowled,
  onDrop,
}: {
  matchId: string;
  onBowled: (balls: ApiBall[]) => void;
  onDrop: (ms: number) => void;
}) {
  const { user, token } = useAuth();
  const [busy, setBusy] = useState<number | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  if (user?.role !== "admin") return null;

  async function run(count: number) {
    setBusy(count);
    setMessage(null);
    try {
      const { balls } = await apiFetch<{ balls: ApiBall[] }>(`/api/matches/${matchId}/simulate`, {
        body: { balls: count },
        token,
      });
      onBowled(balls);
      setMessage({
        kind: "ok",
        text:
          balls.length === 0
            ? "Nothing was bowled. The match may have finished."
            : `Bowled ${balls.length}: ${balls.map((b) => ballLabel(b)).join(" ")}`,
      });
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiClientError ? err.message : "Could not bowl" });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="card" aria-labelledby="sim-heading">
      <h2 id="sim-heading">Admin: simulate</h2>
      <p className="muted small">Bowl balls now instead of waiting for the 3-second timer. The timer keeps running too.</p>
      <div className="actions">
        {OPTIONS.map((o) => (
          <button key={o.count} type="button" className="btn" disabled={busy !== null} onClick={() => run(o.count)}>
            {busy === o.count ? "Bowling…" : o.label}
          </button>
        ))}
      </div>
      <h3 className="sub-heading">Test the reconnect</h3>
      <p className="muted small">
        Cuts your live connection for 10 seconds while the match carries on. When it comes back you should see every
        missed ball filled in, in order.
      </p>
      <button
        type="button"
        className="btn"
        onClick={() => {
          onDrop(10_000);
          setMessage({ kind: "ok", text: "Connection cut for 10 seconds. Watch the feed catch up after." });
        }}
      >
        Simulate network drop (10 s)
      </button>
      <div role="status" className={message ? (message.kind === "ok" ? "notice" : "alert") : undefined}>
        {message?.text}
      </div>
    </section>
  );
}
