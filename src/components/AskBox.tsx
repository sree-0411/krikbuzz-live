"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import { recognizerClass, speak, stopSpeaking, transcriptOf, voiceErrorMessage, type Recognizer } from "@/lib/voice";

interface Reply {
  question: string;
  answer: string;
  answered: boolean;
  spoken: boolean; // asked by voice
}

const noop = () => () => {};
// true only in the browser, and only where speech recognition exists (so the server and the
// first render agree, and Firefox never shows a microphone that cannot work)
function useVoiceSupported() {
  return useSyncExternalStore(noop, () => recognizerClass() !== null, () => false);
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
  const voice = useVoiceSupported();
  const [listening, setListening] = useState(false);
  const recognizer = useRef<Recognizer | null>(null);

  // closing the pop-up (or leaving the page) stops listening and talking
  useEffect(
    () => () => {
      recognizer.current?.abort();
      stopSpeaking();
    },
    [],
  );

  async function ask(question: string, spoken = false) {
    const q = question.trim();
    if (!q || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ answer: string; answered: boolean }>(`/api/matches/${matchId}/ask`, { body: { question: q } });
      setReplies((list) => [{ question: q, answer: r.answer, answered: r.answered, spoken }, ...list].slice(0, 5));
      if (spoken) speak(r.answer, navigator.language); // asked out loud, answered out loud
      setText("");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Could not get an answer");
    } finally {
      setBusy(false);
    }
  }

  function listen() {
    if (listening) {
      recognizer.current?.stop(); // stop now and ask what was heard so far
      return;
    }
    const Recognition = recognizerClass();
    if (!Recognition || busy) return;
    stopSpeaking();
    setError(null);
    const rec = new Recognition();
    rec.lang = navigator.language || "en-IN";
    rec.interimResults = true; // show the words as they are heard
    rec.continuous = false; // one question, then stop
    rec.maxAlternatives = 1;
    let heard = "";
    let asked = false;
    rec.onresult = (e) => {
      const { text: words, final } = transcriptOf(e.results);
      heard = words;
      setText(words.slice(0, MAX_LENGTH));
      if (final && words && !asked) {
        asked = true;
        void ask(words.slice(0, MAX_LENGTH), true);
      }
    };
    rec.onerror = (e) => {
      const message = voiceErrorMessage(e.error);
      if (message) setError(message);
    };
    rec.onend = () => {
      setListening(false);
      recognizer.current = null;
      if (!asked && heard) {
        asked = true;
        void ask(heard.slice(0, MAX_LENGTH), true);
      }
    };
    recognizer.current = rec;
    setListening(true);
    try {
      rec.start();
    } catch {
      setListening(false);
      setError("Couldn't start the microphone. Try again.");
    }
  }

  const Frame = inDialog ? "div" : "section";
  return (
    <Frame className={inDialog ? "ask-body" : "card"} aria-labelledby={inDialog ? undefined : "ask-heading"}>
      {!inDialog && <h2 id="ask-heading">Ask the match</h2>}
      <p className="muted small">
        Answers come from the real match data. If the data cannot answer, it says so.
        {voice && " Tap the microphone to ask out loud."}
      </p>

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
          placeholder={listening ? "Listening…" : "Who is the top scorer?"}
          autoComplete="off"
        />
        {voice && (
          <button
            type="button"
            className={listening ? "mic-btn mic-on" : "mic-btn"}
            aria-pressed={listening}
            aria-label={listening ? "Stop listening" : "Ask by voice"}
            title={listening ? "Stop listening" : "Ask by voice"}
            disabled={busy && !listening}
            onClick={listen}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
              <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
              <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M8.5 21h7" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        )}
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

      <div role="status" className="sr-only">{listening ? "Listening. Ask your question now." : ""}</div>
      <div role="alert">{error && <p className="alert">{error}</p>}</div>

      <div aria-live="polite">
        {replies.length === 0 ? (
          <p className="muted">No questions yet. Try one of the examples above.</p>
        ) : (
          <ul className="replies">
            {replies.map((r, i) => (
              <li key={`${i}-${r.question}`}>
                <p className="q">
                  {r.spoken && (
                    <>
                      <span className="said" aria-hidden="true">
                        🎤
                      </span>
                      <span className="sr-only">Asked by voice: </span>
                    </>
                  )}
                  {r.question}
                </p>
                <p className={r.answered ? "a" : "a muted"}>
                  {r.answer}
                  {r.spoken && (
                    <button type="button" className="replay-btn" onClick={() => speak(r.answer, navigator.language)}>
                      Play again
                    </button>
                  )}
                </p>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Frame>
  );
}
