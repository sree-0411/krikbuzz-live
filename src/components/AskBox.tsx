"use client";

import { useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";

interface Reply {
  question: string;
  answer: string;
  answered: boolean;
}

const EXAMPLES = ["Who is the top scorer?", "What is the run rate?", "How many wickets have fallen?", "Tell me about the last over"];
const MAX_LENGTH = 300;

// "Ask the match": type a question, get an answer worked out from the match data (or an honest "I can't answer that").
// `inDialog`: shown inside the "Ask the match" pop-up, which brings its own heading and frame.
export function AskBox({ matchId, inDialog = false, inputRef }: { matchId: string; inDialog?: boolean; inputRef?: React.Ref<HTMLInputElement> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [replies, setReplies] = useState<Reply[]>([]);

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ answer: string; answered: boolean }>(`/api/matches/${matchId}/ask`, { body: { question: q } });
      setReplies((list) => [{ question: q, answer: r.answer, answered: r.answered }, ...list].slice(0, 5));
      setText("");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Could not get an answer");
    } finally {
      setBusy(false);
    }
  }

  const Frame = inDialog ? "div" : "section";
  return (
    <Frame className={inDialog ? "ask-body" : "card"} aria-labelledby={inDialog ? undefined : "ask-heading"}>
      {!inDialog && <h2 id="ask-heading">Ask the match</h2>}
      <p className="muted small">Answers come from the real match data. If the data cannot answer, it says so.</p>

      <form
        className="chat-form"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(text);
        }}
        noValidate
      >
        <label htmlFor="ask-text" className="sr-only">
          Your question about the match
        </label>
        <input
          id="ask-text"
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={MAX_LENGTH}
          placeholder="Who is the top scorer?"
          autoComplete="off"
        />
        <button type="submit" className="btn btn-accent" disabled={busy || text.trim() === ""}>
          {busy ? "Asking…" : "Ask"}
        </button>
      </form>

      <div className="examples" role="group" aria-label="Example questions">
        {EXAMPLES.map((q) => (
          <button key={q} type="button" className="btn btn-chip small" disabled={busy} onClick={() => void ask(q)}>
            {q}
          </button>
        ))}
      </div>

      <div role="alert">{error && <p className="alert">{error}</p>}</div>

      <div aria-live="polite">
        {replies.length === 0 ? (
          <p className="muted">No questions yet. Try one of the examples above.</p>
        ) : (
          <ul className="replies">
            {replies.map((r, i) => (
              <li key={`${i}-${r.question}`}>
                <p className="q">{r.question}</p>
                <p className={r.answered ? "a" : "a muted"}>{r.answer}</p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Frame>
  );
}
