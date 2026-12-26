"use client";

import { useRef } from "react";

export interface TabDef<K extends string> {
  key: K;
  label: string;
  badge?: number; // a count shown after the label, e.g. new chat messages (hidden at 0)
}

// Accessible tabs: arrow keys, Home and End move between tabs; only the active tab is in the Tab order.
// The panels themselves are rendered by the caller with id `${idPrefix}-panel-${key}`.
export function Tabs<K extends string>({
  tabs,
  active,
  onChange,
  idPrefix,
  label,
}: {
  tabs: TabDef<K>[];
  active: K;
  onChange: (key: K) => void;
  idPrefix: string;
  label: string;
}) {
  const refs = useRef<(HTMLButtonElement | null)[]>([]);

  function move(to: number) {
    const i = (to + tabs.length) % tabs.length;
    onChange(tabs[i].key);
    refs.current[i]?.focus();
  }

  return (
    <div className="tabs" role="tablist" aria-label={label}>
      {tabs.map((t, i) => (
        <button
          key={t.key}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="tab"
          id={`${idPrefix}-tab-${t.key}`}
          aria-selected={t.key === active}
          aria-controls={`${idPrefix}-panel-${t.key}`}
          tabIndex={t.key === active ? 0 : -1}
          className={t.key === active ? "tab tab-active" : "tab"}
          onClick={() => onChange(t.key)}
          onKeyDown={(e) => {
            if (e.key === "ArrowRight") move(i + 1);
            else if (e.key === "ArrowLeft") move(i - 1);
            else if (e.key === "Home") move(0);
            else if (e.key === "End") move(tabs.length - 1);
            else return;
            e.preventDefault();
          }}
        >
          {t.label}
          {t.badge ? (
            <span className="count-badge">
              {t.badge > 99 ? "99+" : t.badge}
              <span className="sr-only"> new</span>
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
