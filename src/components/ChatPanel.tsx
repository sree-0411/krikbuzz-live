"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import type { ChatMessage } from "@/lib/events";
import { useAuth } from "./AuthProvider";

const MAX_LENGTH = 500;

// The match chat room. New messages arrive over the live line (the parent passes them in);
// sending goes over a normal request so the server can check the rate limit and moderation.
export function ChatPanel({
  matchId,
  messages,
  onSent,
}: {
  matchId: string;
  messages: ChatMessage[] | null; // null until the history has loaded
  onSent: (message: ChatMessage) => void;
}) {
  const { user, token } = useAuth();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  // keep the newest message in view
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages?.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setError(null);
    try {
      const { message } = await apiFetch<{ message: ChatMessage }>(`/api/matches/${matchId}/chat`, {
        body: { text: trimmed },
        token,
      });
      onSent(message);
      setText("");
    } catch (err) {
      // 429 (too fast) and 422 (not allowed) come with a friendly sentence from the server
      setError(err instanceof ApiClientError ? err.message : "Could not send your message");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card" aria-labelledby="chat-heading">
      <h2 id="chat-heading">Match chat</h2>

      {messages === null ? (
        <div className="skeleton" role="status" aria-label="Loading the chat">
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <span className="sr-only">Loading the chat…</span>
        </div>
      ) : messages.length === 0 ? (
        <p className="muted">No messages yet. Say something about the match!</p>
      ) : (
        <ul className="chat-list" ref={listRef} role="log" aria-live="polite" aria-label="Match chat messages" tabIndex={0}>
          {messages.map((m) => (
            <li key={m.id} className={m.userId === user?.id ? "chat-mine" : undefined}>
              <span className="chat-name">{m.userId === user?.id ? "You" : m.name}</span>
              <span className="chat-time muted small">
                {new Date(m.createdAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
              </span>
              <span className="chat-text">{m.text}</span>
            </li>
          ))}
        </ul>
      )}

      {user ? (
        <form onSubmit={send} className="chat-form" noValidate>
          <label htmlFor="chat-text" className="sr-only">
            Your message
          </label>
          <input
            id="chat-text"
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={MAX_LENGTH}
            placeholder="Say something about the match…"
            autoComplete="off"
            aria-describedby={error ? "chat-error" : undefined}
          />
          <button type="submit" className="btn btn-accent" disabled={busy || text.trim() === ""}>
            {busy ? "Sending…" : "Send"}
          </button>
        </form>
      ) : (
        <p className="muted">
          <Link href="/login">Log in</Link> or <Link href="/signup">sign up</Link> to join the chat.
        </p>
      )}
      <div id="chat-error" role="alert">
        {error && <p className="alert">{error}</p>}
      </div>
    </section>
  );
}
