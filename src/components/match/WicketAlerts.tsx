"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useAuth } from "@/components/AuthProvider";
import { ApiClientError, apiFetch } from "@/lib/api";
import { alertSupport, base64UrlToBytes, browserEnv } from "@/lib/push";

type State =
  | { kind: "checking" }
  | { kind: "hidden" } // this browser or server cannot do alerts (or this is a dev build without the helper)
  | { kind: "ios-install" }
  | { kind: "ready"; following: boolean };

// "Wicket alerts": a phone notification on every wicket in this match, even with the page closed.
export function WicketAlerts({ matchId }: { matchId: string }) {
  const { token } = useAuth();
  const [state, setState] = useState<State>({ kind: "checking" });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<React.ReactNode>(null);

  useEffect(() => {
    let gone = false;
    const done = (s: State) => !gone && setState(s);
    (async () => {
      const support = alertSupport(browserEnv());
      if (support !== "ok") return done({ kind: support === "ios-install" ? "ios-install" : "hidden" });
      // the offline helper (service worker) receives the alerts. On a first visit it is still being
      // installed, so wait for it; in development builds it never starts, so give up after 5 seconds.
      const reg = await Promise.race([
        navigator.serviceWorker.ready,
        new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 5000)),
      ]);
      const { publicKey } = await apiFetch<{ publicKey: string | null }>("/api/push/key");
      if (!reg || !publicKey) return done({ kind: "hidden" });
      const sub = await reg.pushManager.getSubscription();
      if (!sub || !token || Notification.permission !== "granted") return done({ kind: "ready", following: false });
      const r = await apiFetch<{ following: boolean }>(
        `/api/matches/${matchId}/push?endpoint=${encodeURIComponent(sub.endpoint)}`,
        { token },
      );
      done({ kind: "ready", following: r.following });
    })().catch(() => done({ kind: "hidden" }));
    return () => {
      gone = true;
    };
  }, [matchId, token]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 6000);
    return () => clearTimeout(t);
  }, [note]);

  if (state.kind === "checking" || state.kind === "hidden") return null;

  if (state.kind === "ios-install") {
    return (
      <>
        <button
          type="button"
          className="jump-btn"
          onClick={() => setNote("On iPhone: tap Share, then Add to Home Screen, and open Krikbuzz from there to get wicket alerts.")}
        >
          <Bell /> Wicket alerts
        </button>
        {note && <span className="jump-note" role="status">{note}</span>}
      </>
    );
  }

  async function turnOn() {
    if (!token) {
      setNote(
        <>
          <Link href="/login">Log in</Link> to get wicket alerts.
        </>,
      );
      return;
    }
    const permission = await Notification.requestPermission();
    if (permission !== "granted") {
      setNote("Notifications are blocked for this site. Allow them in your browser settings, then try again.");
      return;
    }
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await apiFetch<{ publicKey: string | null }>("/api/push/key");
    if (!publicKey) throw new ApiClientError(503, "Wicket alerts are not set up on this server");
    const key = base64UrlToBytes(publicKey);
    let sub = await reg.pushManager.getSubscription();
    try {
      sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    } catch {
      // an old sign-up made with a different server key: start again
      await sub?.unsubscribe();
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    }
    await apiFetch(`/api/matches/${matchId}/push`, { token, body: { subscription: sub.toJSON() } });
    setState({ kind: "ready", following: true });
    setNote("Wicket alerts are on. You'll get a notification on every wicket in this match.");
  }

  async function turnOff() {
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub && token) await apiFetch(`/api/matches/${matchId}/push`, { method: "DELETE", token, body: { endpoint: sub.endpoint } });
    setState({ kind: "ready", following: false });
    setNote("Wicket alerts are off.");
  }

  async function toggle() {
    if (busy) return;
    setBusy(true);
    setNote(null);
    try {
      await (state.kind === "ready" && state.following ? turnOff() : turnOn());
    } catch (err) {
      setNote(err instanceof ApiClientError ? err.message : "Could not change wicket alerts. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const on = state.following;
  return (
    <>
      <button type="button" className={on ? "jump-btn jump-on" : "jump-btn"} aria-pressed={on} disabled={busy} onClick={() => void toggle()}>
        <Bell off={!on} /> {busy ? "Wicket alerts…" : on ? "Wicket alerts on" : "Wicket alerts"}
      </button>
      {note && <span className="jump-note" role="status">{note}</span>}
    </>
  );
}

function Bell({ off = false }: { off?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" className="jump-icon">
      <path
        d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15L6 16zM10 20a2 2 0 0 0 4 0"
        fill={off ? "none" : "currentColor"}
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
    </svg>
  );
}
