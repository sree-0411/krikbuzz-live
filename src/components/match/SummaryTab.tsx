"use client";

import type { Scoreboard } from "@/lib/cricket/scoreboard";
import { currentPartnership, projectedScore, runsPerOver, type GameScorecard } from "@/lib/cricket/scorecard";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import { SummaryPanel } from "../SummaryPanel";
import { teamSlot } from "./chips";
import { OversChart } from "./OversChart";

// The overview: who is in, the numbers that matter right now, the shape of the game, and the last recap.
export function SummaryTab({
  match,
  balls,
  sb,
  card,
}: {
  match: MatchInfo;
  balls: Ball[];
  sb: Scoreboard;
  card: GameScorecard;
}) {
  const batting = card.cards.find((c) => c.status === "batting") ?? null;
  const current = card.cards.find((c) => c.innings === sb.innings) ?? card.cards[0];
  const partnership = balls.some((b) => b.innings === sb.innings) ? currentPartnership(match, balls, sb.innings) : null;
  const projected = sb.target === null ? projectedScore(sb.runs, sb.legalBalls, match.oversLimit) : null;
  const inningsBalls = balls.filter((b) => b.innings === sb.innings);
  const fours = inningsBalls.filter((b) => b.runs === 4 && (b.extraType === null || b.extraType === "noball")).length;
  const sixes = inningsBalls.filter((b) => b.runs === 6 && (b.extraType === null || b.extraType === "noball")).length;
  const dots = inningsBalls.filter((b) => b.isLegal && b.runs + b.extraRuns === 0).length;
  const overBars = runsPerOver(balls, sb.innings);
  const lastFive = overBars.slice(-5);
  const lastFiveRuns = lastFive.reduce((n, o) => n + o.runs, 0);
  const lastFiveWkts = lastFive.reduce((n, o) => n + o.wickets, 0);

  return (
    <div className="summary-grid">
      <section className="card" aria-labelledby="crease-heading">
        <h2 id="crease-heading">At the crease</h2>
        {!batting ? (
          <p className="muted">Nobody is batting right now. The next innings starts in a moment.</p>
        ) : (
          <>
            <table className="stats">
              <caption className="sr-only">Batters at the crease</caption>
              <thead>
                <tr>
                  <th scope="col">Batter</th>
                  <th scope="col" className="num">
                    R
                  </th>
                  <th scope="col" className="num">
                    B
                  </th>
                  <th scope="col" className="num">
                    SR
                  </th>
                </tr>
              </thead>
              <tbody>
                {batting.batting
                  .filter((r) => r.state === "batting")
                  .sort((a, b) => Number(b.onStrike) - Number(a.onStrike))
                  .map((r) => (
                    <tr key={r.name}>
                      <th scope="row">
                        {r.name}
                        {r.onStrike && <span aria-label=" on strike">*</span>}
                      </th>
                      <td className="num strong">{r.runs}</td>
                      <td className="num">{r.balls}</td>
                      <td className="num">{r.strikeRate === null ? "-" : r.strikeRate.toFixed(1)}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
            {partnership && (
              <p className="small">
                Partnership <strong>{partnership.runs}</strong>{" "}
                <span className="muted">({partnership.balls} balls)</span>
              </p>
            )}
            {(() => {
              const bowler = batting.bowling.find((b) => b.name === sb.bowler);
              return bowler ? (
                <p className="small">
                  Bowling: <strong>{bowler.name}</strong>{" "}
                  <span className="muted">
                    {bowler.overs} ov, {bowler.wickets}-{bowler.runs}
                    {bowler.economy !== null && <>, economy {bowler.economy.toFixed(2)}</>}
                  </span>
                </p>
              ) : null;
            })()}
          </>
        )}
      </section>

      <section className="card" aria-labelledby="numbers-heading">
        <h2 id="numbers-heading">Key numbers</h2>
        <dl className="key-numbers">
          <div className="kn-hot">
            <dt>Run rate</dt>
            <dd>{sb.runRate.toFixed(2)}</dd>
          </div>
          {sb.requiredRate !== null && !sb.finished && (
            <div>
              <dt>Required rate</dt>
              <dd>{sb.requiredRate.toFixed(2)}</dd>
            </div>
          )}
          {projected !== null && !sb.finished && (
            <div>
              <dt>Projected at this rate</dt>
              <dd>{projected}</dd>
            </div>
          )}
          {lastFive.length > 0 && (
            <div>
              <dt>Last {lastFive.length === 1 ? "over" : `${lastFive.length} overs`}</dt>
              <dd>
                {lastFiveRuns}/{lastFiveWkts}
              </dd>
            </div>
          )}
          <div>
            <dt>Fours / sixes</dt>
            <dd>
              {fours} / {sixes}
            </dd>
          </div>
          <div>
            <dt>Dot balls</dt>
            <dd>{dots}</dd>
          </div>
          <div>
            <dt>Extras</dt>
            <dd>{current.extras.total}</dd>
          </div>
        </dl>
        <p className="muted small">For {sb.battingTeam}&apos;s innings. Worked out from every ball bowled.</p>
      </section>

      <section className="card span-2" aria-labelledby="manhattan-heading">
        <h2 id="manhattan-heading">Runs per over</h2>
        <OversChart
          overs={match.oversLimit}
          series={card.cards
            .filter((c) => c.status !== "yet to bat")
            .map((c) => ({ team: c.team, slot: teamSlot(match, c.team), bars: runsPerOver(balls, c.innings) }))}
        />
      </section>

      <section className="card" aria-labelledby="fow-heading">
        <h2 id="fow-heading">Fall of wickets</h2>
        {current.fallOfWickets.length === 0 ? (
          <p className="muted">No wickets yet in this innings.</p>
        ) : (
          <ol className="fow">
            {current.fallOfWickets
              .slice()
              .reverse()
              .map((f) => (
                <li key={f.wicket}>
                  <strong>
                    {f.runs}-{f.wicket}
                  </strong>{" "}
                  <span>{f.batter}</span> <span className="muted small">({f.overs} ov)</span>
                </li>
              ))}
          </ol>
        )}
      </section>

      <SummaryPanel matchId={match.id} refreshKey={`${sb.innings}:${sb.finished}`} />
    </div>
  );
}
