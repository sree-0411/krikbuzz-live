"use client";

import { WicketAlerts } from "./WicketAlerts";
import { Fragment, useState } from "react";
import { ballLabel, ballSpoken, type Scoreboard } from "@/lib/cricket/scoreboard";
import { gameResult, projectedScore, type GameScorecard, type TeamCard } from "@/lib/cricket/scorecard";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import type { LiveStatus } from "@/lib/liveMatch";
import { burstOf, chipClass, teamShort, teamSlot } from "./chips";

// The top of the match page: both teams side by side, what the match needs next, who is in,
// the last few balls, and a short burst on screen for every four, six and wicket.
export function ScoreHeader({
  match,
  status,
  online,
  liveStatus,
  sb,
  card,
  recent,
  hasBalls,
  predictOver,
  onJump,
  unread,
  latestChat,
}: {
  match: MatchInfo & { status: string };
  status: string;
  online: boolean;
  liveStatus: LiveStatus;
  sb: Scoreboard;
  card: GameScorecard;
  recent: Ball[]; // the last balls of the current innings, oldest first
  hasBalls: boolean;
  predictOver: number | null; // the over (1-based) fans can still predict, if any
  onJump: (to: "predict" | "chat") => void;
  unread: number; // chat messages from others not seen yet
  latestChat: { id: number; name: string; text: string } | null; // the newest chat message, shown as one line
}) {
  const last = recent.at(-1);
  // Only balls that arrive after the page opened get a burst, not the ones already on screen.
  const [firstSeq] = useState(() => last?.seq ?? 0);
  const burst = last && last.seq > firstSeq ? burstOf(last) : null;

  const result = gameResult(card);
  const batting = card.cards.find((c) => c.status === "batting");
  const striker = batting?.batting.find((r) => r.onStrike);
  const other = batting?.batting.find((r) => r.state === "batting" && !r.onStrike);
  const bowler = batting?.bowling.find((b) => b.name === sb.bowler);
  const projected =
    sb.target === null && !sb.finished ? projectedScore(sb.runs, sb.legalBalls, match.oversLimit) : null;
  const connected = online && liveStatus === "live";
  const ticking = connected && status === "live" && hasBalls && !sb.finished && !result;

  return (
    <section className="hero" aria-labelledby="score-heading">
      <div className="hero-top">
        <div>
          <p className="hero-kicker">
            {status === "live" ? (
              <span className="live-pill">
                <span className="live-dot" aria-hidden="true" />
                Live
              </span>
            ) : (
              <span className="live-pill live-pill-off">{status}</span>
            )}
            <span>
              T20 · {match.oversLimit} overs a side{card.game > 1 && <> · game {card.game}</>}
            </span>
          </p>
          <h1 id="score-heading">
            {match.teamA} <span className="vs">vs</span> {match.teamB}
          </h1>
        </div>
        <span className={`conn ${connected ? "conn-ok" : "conn-wait"}`} role="status">
          <span className="conn-dot" aria-hidden="true" />
          {!online
            ? "Offline"
            : liveStatus === "live"
              ? "Connected"
              : liveStatus === "connecting"
                ? "Connecting…"
                : "Reconnecting…"}
        </span>
      </div>

      <div className="teams-row">
        {card.cards.map((c) => (
          <TeamScore key={c.innings} card={c} slot={teamSlot(match, c.team)} batting={c.status === "batting"} />
        ))}
      </div>

      <Situation sb={sb} result={result} hasBalls={hasBalls} projected={projected} oversLimit={match.oversLimit} />

      {batting && (striker || bowler) && (
        <ul className="crease" aria-label="At the crease">
          {[striker, other].map(
            (r) =>
              r && (
                <li key={r.name} className={r.onStrike ? "crease-item on-strike" : "crease-item"}>
                  <span className="crease-name">
                    {r.name}
                    {r.onStrike && (
                      <span className="strike-mark" aria-label=" on strike">
                        *
                      </span>
                    )}
                  </span>
                  <span className="crease-fig">
                    <strong>{r.runs}</strong> <span className="dim">({r.balls})</span>
                  </span>
                </li>
              ),
          )}
          {bowler && (
            <li className="crease-item crease-bowler">
              <span className="crease-name">
                {bowler.name} <span className="dim">bowling</span>
              </span>
              <span className="crease-fig">
                <strong>
                  {bowler.wickets}-{bowler.runs}
                </strong>{" "}
                <span className="dim">({bowler.overs})</span>
              </span>
            </li>
          )}
        </ul>
      )}

      {latestChat && (
        // re-mounts for every new message, so it fades in; only accepted messages ever reach the page
        <button
          key={latestChat.id}
          type="button"
          className="ticker"
          onClick={() => onJump("chat")}
          aria-label={`Latest chat message, from ${latestChat.name}: ${latestChat.text}. Open the chat.`}
        >
          <span className="ticker-tag" aria-hidden="true">
            Chat
          </span>
          <span className="ticker-text" aria-hidden="true">
            <strong>{latestChat.name}:</strong> {latestChat.text}
          </span>
        </button>
      )}

      <div className="hero-foot">
        {recent.length > 0 && (
          <div className="recent-wrap">
            <span className="hero-label">Recent</span>
            <ol className="recent" aria-label="Recent balls, oldest first">
              {recent.map((b, i) => (
                <Fragment key={b.seq}>
                  {i > 0 && b.over !== recent[i - 1].over && (
                    <li className="over-sep" aria-hidden="true">
                      |
                    </li>
                  )}
                  <li className={`chip ${chipClass(b)}`}>
                    <span aria-hidden="true">{ballLabel(b)}</span>
                    <span className="sr-only">
                      Over {b.over}.{b.ballInOver}: {ballSpoken(b)}
                    </span>
                  </li>
                </Fragment>
              ))}
            </ol>
          </div>
        )}
        <div className="jump">
          {predictOver !== null && (
            <button type="button" className="jump-btn jump-hot" onClick={() => onJump("predict")}>
              Predict over {predictOver}
            </button>
          )}
          <button type="button" className="jump-btn" onClick={() => onJump("chat")}>
            Chat
            {unread > 0 && (
              <span className="count-badge">
                {unread > 99 ? "99+" : unread}
                <span className="sr-only"> new {unread === 1 ? "message" : "messages"}</span>
              </span>
            )}
          </button>
          <WicketAlerts matchId={match.id} />
        </div>
      </div>

      {/* restarts with every new ball: a thin bar that fills up until the next one is due (every 3 seconds) */}
      {ticking && (
        <div className="next-ball" aria-hidden="true">
          <span key={last?.seq ?? 0} />
        </div>
      )}

      {burst && last && (
        <div key={last.seq} className={`burst burst-${burst.kind}`} aria-hidden="true">
          <span>{burst.text}</span>
        </div>
      )}
    </section>
  );
}

function Situation({
  sb,
  result,
  hasBalls,
  projected,
  oversLimit,
}: {
  sb: Scoreboard;
  result: string | null;
  hasBalls: boolean;
  projected: number | null;
  oversLimit: number;
}) {
  if (!hasBalls) return <p className="situation dim">The toss is done. Waiting for the first ball…</p>;
  if (result)
    return (
      <p className="situation">
        <strong className="result">{result}</strong> <span className="dim">· the next game starts in a moment</span>
      </p>
    );
  if (sb.finished)
    return (
      <p className="situation">
        <strong>Innings break.</strong>{" "}
        <span className="dim">
          {sb.bowlingTeam} need {sb.runs + 1} to win.
        </span>
      </p>
    );

  const chasing = sb.target !== null && sb.runsNeeded !== null;
  const progress = chasing ? sb.runs / sb.target! : sb.legalBalls / (oversLimit * 6);
  return (
    <div className="situation">
      <p>
        {chasing ? (
          <strong>
            {sb.battingTeam} need <span className="hl">{sb.runsNeeded}</span> from{" "}
            <span className="hl">{sb.ballsRemaining}</span> balls
          </strong>
        ) : (
          <strong>{sb.battingTeam} batting first</strong>
        )}
        <span className="rates">
          <span>
            CRR <strong>{sb.runRate.toFixed(2)}</strong>
          </span>
          {sb.requiredRate !== null && (
            <span>
              RRR <strong>{sb.requiredRate.toFixed(2)}</strong>
            </span>
          )}
          {projected !== null && (
            <span>
              Projected <strong>{projected}</strong>
            </span>
          )}
        </span>
      </p>
      <div
        className="progress"
        role="progressbar"
        aria-label={chasing ? "Chase progress" : "Innings progress"}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(Math.min(1, progress) * 100)}
        aria-valuetext={chasing ? `${sb.runs} of ${sb.target} runs` : `${sb.overs} of ${oversLimit} overs`}
      >
        <span style={{ width: `${Math.min(100, progress * 100)}%` }} />
      </div>
    </div>
  );
}

function TeamScore({ card, slot, batting }: { card: TeamCard; slot: 1 | 2; batting: boolean }) {
  return (
    <div className={`team-score team-${slot}${batting ? " team-batting" : ""}`}>
      <span className="team-badge" aria-hidden="true">
        {teamShort(card.team)}
      </span>
      <span className="team-text">
        <span className="team-name">
          {card.team}
          {batting && <span className="bat-pill">batting</span>}
        </span>
        {card.status === "yet to bat" ? (
          <span className="team-runs team-yet">Yet to bat</span>
        ) : (
          <span className="team-runs">
            {/* re-mounts when the score changes, so the number gives a small bump */}
            <span key={`${card.runs}/${card.wickets}`} className="bump">
              {card.runs}/{card.wickets}
            </span>{" "}
            <span className="team-overs">({card.overs})</span>
          </span>
        )}
      </span>
    </div>
  );
}
