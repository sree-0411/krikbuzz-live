"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import type { ChatMessage } from "@/lib/events";
import { useAuth } from "./AuthProvider";

const MAX_LENGTH = 500;
const AVATAR_COLOURS = 6;
const NEAR_BOTTOM_PX = 40; // closer than this to the end counts as "reading the newest messages"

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
// The list follows new messages only while the fan is at the bottom; scrolled up to read, they get a
// "new messages" button instead of being yanked away.
export function ChatPanel({
  matchId,
  messages,
  onSent,
  watchers,
  onClose,
  inputRef,
}: {
  matchId: string;
  messages: ChatMessage[] | null; // null until the history has loaded
  onSent: (message: ChatMessage) => void;
  watchers: number | null; // fans with the match open, when known
  onClose?: () => void; // shown as a close button when the chat is a pop-up sheet (phones)
  inputRef?: React.RefObject<HTMLInputElement | null>;
}) {
  const { user, token } = useAuth();
  const [text, setText] = useState("");
  const [pending, setPending] = useState<{ key: number; text: string }[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [seen, setSeen] = useState(0); // messages on screen the last time the fan was at the bottom
  const nextKey = useRef(0);
  const listRef = useRef<HTMLUListElement>(null);
  const ownInput = useRef<HTMLInputElement>(null);
  const input = inputRef ?? ownInput;
  const touchY = useRef<number | null>(null);

  const count = (messages?.length ?? 0) + pending.length;
  const newBelow = atBottom ? 0 : Math.max(0, count - seen);

  // keep the newest message in view, but only while the fan is down there
  useEffect(() => {
    const el = listRef.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  }, [count, atBottom]);

  // The list can be hidden (another tab, a closed sheet) and has no height then. When it appears
  // or changes size, go to the newest message again, unless the fan had scrolled up to read.
  const atBottomNow = useRef(true);
  useEffect(() => {
    atBottomNow.current = atBottom;
  });
  const listShown = messages !== null && count > 0;
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (atBottomNow.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [listShown]);

  function onScroll() {
    const el = listRef.current;
    if (!el) return;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM_PX;
    setAtBottom(bottom);
    if (bottom) setSeen(count);
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed) return;
    const key = nextKey.current++;
    setPending((list) => [...list, { key, text: trimmed }]);
    setText("");
    setError(null);
    setAtBottom(true); // your own message always brings you to the bottom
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
      {/* swipe this strip down to close the sheet on a phone */}
      <div
        className="chat-strip"
        onTouchStart={(e) => (touchY.current = e.touches[0].clientY)}
        onTouchEnd={(e) => {
          if (onClose && touchY.current !== null && e.changedTouches[0].clientY - touchY.current > 70) onClose();
          touchY.current = null;
        }}
      >
        <span className="sheet-grip" aria-hidden="true" />
        <div className="chat-strip-row">
          <h2 id="chat-heading">Match chat</h2>
          {watchers !== null && watchers > 0 && (
            <span className="watching">
              <span className="watching-dot" aria-hidden="true" />
              {watchers} watching
            </span>
          )}
          {onClose && (
            <button type="button" className="icon-btn chat-close" aria-label="Close the chat" onClick={onClose}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <div className="chat-body">
        {messages === null ? (
          <div className="skeleton chat-empty" role="status" aria-label="Loading the chat">
            <div className="skeleton-line" />
            <div className="skeleton-line" />
            <span className="sr-only">Loading the chat…</span>
          </div>
        ) : messages.length === 0 && pending.length === 0 ? (
          <div className="chat-empty chat-empty-state">
            <svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true">
              <path
                d="M4 5h16v10H9l-5 4V5z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinejoin="round"
              />
            </svg>
            <p>
              <strong>Be the first to say something.</strong>
            </p>
            {user ? (
              <button type="button" className="btn btn-chip" onClick={() => input.current?.focus()}>
                Start the conversation
              </button>
            ) : (
              <p className="muted small">Log in to start the conversation.</p>
            )}
          </div>
        ) : (
          <ul
            className="chat-list"
            ref={listRef}
            onScroll={onScroll}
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
        {newBelow > 0 && (
          <button type="button" className="new-below" onClick={() => setAtBottom(true)}>
            {newBelow} new {newBelow === 1 ? "message" : "messages"} ↓
          </button>
        )}
      </div>

      {user ? (
        <form onSubmit={send} className="chat-form" noValidate>
          <label htmlFor="chat-text" className="sr-only">
            Your message
          </label>
          <input
            id="chat-text"
            ref={input}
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
        <p className="muted chat-login">
          <Link href="/login">Log in</Link> or <Link href="/signup">sign up</Link> to join the chat.
        </p>
      )}
      <div id="chat-error" role="alert">
        {error && <p className="alert">{error}</p>}
      </div>
    </section>
  );
}
