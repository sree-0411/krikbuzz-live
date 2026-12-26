"use client";

import { ballLabel, ballSpoken, type Scoreboard } from "@/lib/cricket/scoreboard";
import { gameResult, projectedScore, type GameScorecard, type TeamCard } from "@/lib/cricket/scorecard";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import type { LiveStatus } from "@/lib/liveMatch";
import { chipClass } from "./chips";

// The top of the match page: both teams side by side, what the match needs next, who is in, and this over.
export function ScoreHeader({
  match,
  status,
  online,
  liveStatus,
  sb,
  card,
  thisOver,
  hasBalls,
}: {
  match: MatchInfo & { status: string };
  status: string;
  online: boolean;
  liveStatus: LiveStatus;
  sb: Scoreboard;
  card: GameScorecard;
  thisOver: Ball[];
  hasBalls: boolean;
}) {
  const result = gameResult(card);
  const batting = card.cards.find((c) => c.status === "batting");
  const striker = batting?.batting.find((r) => r.onStrike);
  const other = batting?.batting.find((r) => r.state === "batting" && !r.onStrike);
  const bowler = batting?.bowling.find((b) => b.name === sb.bowler);
  const projected = sb.target === null && !sb.finished ? projectedScore(sb.runs, sb.legalBalls, match.oversLimit) : null;

  return (
    <section className="card score-header" aria-labelledby="score-heading">
      <div className="match-head">
        <div>
          <h1 id="score-heading">
            {match.teamA} vs {match.teamB}
          </h1>
          <p className="muted small">
            T20 · {match.oversLimit} overs a side{card.game > 1 && <> · game {card.game} of the looping demo</>}
          </p>
        </div>
        <span className="badges">
          <span className={`badge ${online && liveStatus === "live" ? "badge-ok" : "badge-wait"}`}>
            {!online ? "Offline" : liveStatus === "live" ? "Connected" : liveStatus === "connecting" ? "Connecting…" : "Reconnecting…"}
          </span>
          <span className={`badge ${status === "live" ? "badge-live" : "badge-fan"}`}>{status}</span>
        </span>
      </div>

      <div className="teams-row">
        {card.cards.map((c) => (
          <TeamScore key={c.innings} card={c} batting={c.status === "batting"} />
        ))}
      </div>

      {!hasBalls ? (
        <p className="situation muted">The toss is done. Waiting for the first ball…</p>
      ) : result ? (
        <p className="situation">
          <strong>{result}.</strong> <span className="muted">The next game starts in a moment.</span>
        </p>
      ) : sb.finished ? (
        <p className="situation">
          <strong>Innings break.</strong> <span className="muted">{sb.bowlingTeam} need {sb.runs + 1} to win.</span>
        </p>
      ) : (
        <p className="situation">
          {sb.target !== null && sb.runsNeeded !== null ? (
            <>
              <strong>
                {sb.battingTeam} need {sb.runsNeeded} from {sb.ballsRemaining} balls
              </strong>
              <span className="muted">
                {" "}
                · current rate {sb.runRate.toFixed(2)}
                {sb.requiredRate !== null && <> · required {sb.requiredRate.toFixed(2)}</>}
              </span>
            </>
          ) : (
            <>
              <strong>{sb.battingTeam} batting first</strong>
              <span className="muted">
                {" "}
                · current rate {sb.runRate.toFixed(2)}
                {projected !== null && <> · on course for about {projected}</>}
              </span>
            </>
          )}
        </p>
      )}

      {batting && (
        <div className="crease" aria-label="At the crease">
          <dl>
            {[striker, other].map(
              (r) =>
                r && (
                  <div key={r.name}>
                    <dt>
                      {r.name}
                      {r.onStrike && <span aria-label=" on strike">*</span>}
                    </dt>
                    <dd>
                      <strong>{r.runs}</strong> <span className="muted">({r.balls})</span>
                    </dd>
                  </div>
                ),
            )}
            {bowler && (
              <div>
                <dt>
                  {bowler.name} <span className="muted small">bowling</span>
                </dt>
                <dd>
                  <strong>
                    {bowler.wickets}-{bowler.runs}
                  </strong>{" "}
                  <span className="muted">({bowler.overs})</span>
                </dd>
              </div>
            )}
          </dl>
        </div>
      )}

      {thisOver.length > 0 && (
        <div className="this-over">
          <span className="muted small">This over</span>
          <ol className="chips" aria-label={`Balls in over ${thisOver[0].over + 1}`}>
            {thisOver.map((b) => (
              <li key={b.seq} className={`chip ${chipClass(b)}`}>
                <span aria-hidden="true">{ballLabel(b)}</span>
                <span className="sr-only">{ballSpoken(b)}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  );
}

function TeamScore({ card, batting }: { card: TeamCard; batting: boolean }) {
  return (
    <div className={batting ? "team-score team-batting" : "team-score"}>
      <span className="team-name">
        {card.team}
        {batting && <span className="sr-only"> (batting)</span>}
      </span>
      {card.status === "yet to bat" ? (
        <span className="team-runs muted">Yet to bat</span>
      ) : (
        <span className="team-runs">
          {card.runs}/{card.wickets} <span className="team-overs">({card.overs})</span>
        </span>
      )}
    </div>
  );
}
