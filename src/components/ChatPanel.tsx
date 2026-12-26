"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import type { ChatMessage } from "@/lib/events";
import { useAuth } from "./AuthProvider";

const MAX_LENGTH = 500;
const AVATAR_COLOURS = 6;

// The same name always gets the same avatar colour (decoration only: the name is always written next to it).
function avatarOf(name: string): { initial: string; tone: number } {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return { initial: (name.trim()[0] ?? "?").toUpperCase(), tone: h % AVATAR_COLOURS };
}

const timeOf = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

// The match chat room. New messages arrive over the live line (the parent passes them in);
// sending goes over a normal request so the server can check the rate limit and moderation.
// A sent message shows at once, greyed out ("Sending…"), and is replaced by the real one when the
// server accepts it, or removed with the reason when it refuses it: the wait for checks is never felt.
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
  const [pending, setPending] = useState<{ key: number; text: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const nextKey = useRef(0);
  const listRef = useRef<HTMLUListElement>(null);

  // keep the newest message in view
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages?.length, pending.length]);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    const key = nextKey.current++;
    setPending((list) => [...list, { key, text: trimmed }]);
    setText("");
    setError(null);
    try {
      const { message } = await apiFetch<{ message: ChatMessage }>(`/api/matches/${matchId}/chat`, {
        body: { text: trimmed },
        token,
      });
      onSent(message);
    } catch (err) {
      // 429 (too fast), 422 (not allowed) and 403 (muted) come with a friendly sentence from the server
      setError(err instanceof ApiClientError ? err.message : "Could not send your message");
      setText((current) => current || trimmed); // give the text back so it can be edited or sent again
    } finally {
      setPending((list) => list.filter((p) => p.key !== key));
    }
  }

  return (
    <section className="card play-card chat-card" id="chat-card" tabIndex={-1} aria-labelledby="chat-heading">
      <div className="card-head">
        <h2 id="chat-heading">Match chat</h2>
        <span className="over-tag">5 msgs / 10 s</span>
      </div>

      {messages === null ? (
        <div className="skeleton" role="status" aria-label="Loading the chat">
          <div className="skeleton-line" />
          <div className="skeleton-line" />
          <span className="sr-only">Loading the chat…</span>
        </div>
      ) : messages.length === 0 && pending.length === 0 ? (
        <p className="muted chat-empty">No messages yet. Say something about the match!</p>
      ) : (
        <ul
          className="chat-list"
          ref={listRef}
          role="log"
          aria-live="polite"
          aria-label="Match chat messages"
          tabIndex={0}
        >
          {messages.map((m) => {
            const mine = m.userId === user?.id;
            const av = avatarOf(m.name);
            return (
              <li key={m.id} className={mine ? "msg msg-mine" : "msg"}>
                {!mine && (
                  <span className={`avatar tone-${av.tone}`} aria-hidden="true">
                    {av.initial}
                  </span>
                )}
                <div className="bubble">
                  <span className="chat-meta">
                    <span className="chat-name">{mine ? "You" : m.name}</span>
                    <span className="chat-time">{timeOf(m.createdAt)}</span>
                  </span>
                  <span className="chat-text">{m.text}</span>
                </div>
              </li>
            );
          })}
          {pending.map((p) => (
            <li key={`pending-${p.key}`} className="msg msg-mine chat-pending">
              <div className="bubble">
                <span className="chat-meta">
                  <span className="chat-name">You</span>
                  <span className="chat-time">Sending…</span>
                </span>
                <span className="chat-text">{p.text}</span>
              </div>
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
          <button type="submit" className="btn btn-accent" disabled={text.trim() === ""}>
            Send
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
