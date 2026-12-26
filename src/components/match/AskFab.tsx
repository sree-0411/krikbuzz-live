"use client";

import { useEffect, useRef, useState } from "react";
import { AskBox } from "../AskBox";

// A round "Ask" button fixed at the bottom right that opens "Ask the match" in a pop-up.
// It uses the browser's own modal <dialog>: focus stays inside while it is open, Escape closes it,
// and focus returns to the button afterwards. The answers are kept while it is closed.
export function AskFab({ matchId }: { matchId: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      input.current?.focus();
    } else if (!open && d.open) d.close();
  }, [open]);

  return (
    <>
      <button
        ref={button}
        type="button"
        className="ask-fab"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <path
            d="M4 5h16v10H9l-5 4V5z"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinejoin="round"
          />
          <path d="M9 9.5h6M9 12h4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        <span>Ask the match</span>
      </button>

      <dialog
        ref={dialog}
        className="ask-dialog"
        aria-labelledby="ask-dialog-heading"
        onClose={() => {
          setOpen(false);
          button.current?.focus();
        }}
        onClick={(e) => {
          if (e.target === dialog.current) setOpen(false); // a click on the dimmed backdrop closes it
        }}
      >
        <div className="ask-dialog-inner">
          <div className="ask-dialog-head">
            <h2 id="ask-dialog-heading">Ask the match</h2>
            <button type="button" className="icon-btn" aria-label="Close" onClick={() => setOpen(false)}>
              <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
              </svg>
            </button>
          </div>
          <AskBox matchId={matchId} inDialog inputRef={input} />
        </div>
      </dialog>
    </>
  );
}
