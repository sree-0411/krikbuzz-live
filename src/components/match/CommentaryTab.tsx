"use client";

import { useState } from "react";
import { ballLabel, ballSpoken } from "@/lib/cricket/scoreboard";
import type { GameScorecard } from "@/lib/cricket/scorecard";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import { chipClass, teamSlot } from "./chips";

type Filter = "all" | "boundaries" | "wickets";
const OVERS_PER_PAGE = 6; // newest overs first; older ones one click away
const FILTERS: { key: Filter; label: string }[] = [
  { key: "all", label: "All balls" },
  { key: "boundaries", label: "Fours & sixes" },
  { key: "wickets", label: "Wickets" },
];

interface OverGroup {
  over: number; // 0-based
  balls: Ball[]; // newest first
  runs: number;
  scoreAfter: string; // "98/2"
}

// Ball by ball, newest first, grouped by over, for either innings of this game.
export function CommentaryTab({
  match,
  balls,
  card,
  currentInnings,
}: {
  match: MatchInfo;
  balls: Ball[];
  card: GameScorecard;
  currentInnings: number;
}) {
  const started = card.cards.filter((c) => c.status !== "yet to bat");
  const [chosen, setChosen] = useState<number | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [pages, setPages] = useState(1);
  // a choice from the previous game no longer applies once a new game starts
  const innings = chosen !== null && started.some((c) => c.innings === chosen) ? chosen : currentInnings;
  const team = card.cards.find((c) => c.innings === innings)?.team ?? "";

  // walk the innings once, oldest first, keeping the running score at the end of each over
  const groups: OverGroup[] = [];
  let runs = 0;
  let wickets = 0;
  for (const b of balls) {
    if (b.innings !== innings) continue;
    runs += b.runs + b.extraRuns;
    if (b.isWicket) wickets += 1;
    let g = groups.at(-1);
    if (!g || g.over !== b.over) groups.push((g = { over: b.over, balls: [], runs: 0, scoreAfter: "" }));
    g.balls.unshift(b);
    g.runs += b.runs + b.extraRuns;
    g.scoreAfter = `${runs}/${wickets}`;
  }
  const keep = (b: Ball) =>
    filter === "all"
      ? true
      : filter === "wickets"
        ? b.isWicket
        : b.runs >= 4 && (b.extraType === null || b.extraType === "noball");
  const visible = groups
    .slice()
    .reverse()
    .map((g) => ({ ...g, balls: g.balls.filter(keep) }))
    .filter((g) => g.balls.length > 0);
  const shownGroups = visible.slice(0, pages * OVERS_PER_PAGE);
  const hiddenOvers = visible.length - shownGroups.length;

  return (
    <section className={`card team-card team-${teamSlot(match, team)}`} aria-labelledby="commentary-heading">
      <div className="commentary-head">
        <h2 id="commentary-heading">Commentary</h2>
        {started.length > 1 && (
          <div className="segmented" role="group" aria-label="Innings">
            {started.map((c) => (
              <button
                key={c.innings}
                type="button"
                className={c.innings === innings ? "seg seg-on" : "seg"}
                aria-pressed={c.innings === innings}
                onClick={() => {
                  setChosen(c.innings);
                  setPages(1);
                }}
              >
                {c.team}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="segmented" role="group" aria-label="Show">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={f.key === filter ? "seg seg-on" : "seg"}
            aria-pressed={f.key === filter}
            onClick={() => {
              setFilter(f.key);
              setPages(1);
            }}
          >
            {f.label}
          </button>
        ))}
      </div>

      {visible.length === 0 ? (
        <p className="muted">
          {groups.length === 0
            ? "No balls yet. They appear here the moment they are bowled."
            : filter === "wickets"
              ? `No wickets yet in ${team}'s innings.`
              : `No fours or sixes yet in ${team}'s innings.`}
        </p>
      ) : (
        <div className="overs">
          {shownGroups.map((g) => (
            <div key={g.over} className="over-group">
              <h3 className="over-head">
                <span>Over {g.over + 1}</span>
                <span className="muted small">
                  {g.runs} run{g.runs === 1 ? "" : "s"} · {team} {g.scoreAfter}
                </span>
              </h3>
              <ul className="feed">
                {g.balls.map((b) => (
                  <li key={b.seq}>
                    <span className="ball-no">
                      {b.over}.{b.ballInOver}
                    </span>
                    <span className={`chip ${chipClass(b)}`}>
                      <span aria-hidden="true">{ballLabel(b)}</span>
                      <span className="sr-only">{ballSpoken(b)}</span>
                    </span>
                    <span>
                      {b.bowler} to {b.batsman}
                      {b.isWicket && b.wicketKind ? `, OUT (${b.wicketKind})` : ""}
                      {b.commentary && <span className="commentary">{b.commentary}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {hiddenOvers > 0 && (
            <button type="button" className="btn btn-chip more-btn" onClick={() => setPages((n) => n + 1)}>
              Show {Math.min(hiddenOvers, OVERS_PER_PAGE)} earlier{" "}
              {Math.min(hiddenOvers, OVERS_PER_PAGE) === 1 ? "over" : "overs"}
            </button>
          )}
        </div>
      )}
    </section>
  );
}
