"use client";

import type { GameScorecard, TeamCard } from "@/lib/cricket/scorecard";
import type { MatchInfo } from "@/lib/cricket/types";
import { teamShort, teamSlot } from "./chips";

// Both teams side by side (stacked on a phone). A team that has not batted yet shows its playing XI.
export function ScorecardTab({ match, card }: { match: MatchInfo; card: GameScorecard }) {
  return (
    <div className="side-by-side">
      {card.cards.map((c) => (
        <TeamScorecard key={c.innings} card={c} slot={teamSlot(match, c.team)} />
      ))}
    </div>
  );
}

const ROLE = (i: number) => (i < 6 ? "Batter" : "Bowler"); // the simulated squads: 1-6 bat, 7-11 bowl

function TeamScorecard({ card, slot }: { card: TeamCard; slot: 1 | 2 }) {
  const headingId = `sc-${card.innings}`;
  return (
    <section className={`card team-card team-${slot}`} aria-labelledby={headingId}>
      <div className="team-card-head">
        <h2 id={headingId}>
          <span className="team-badge team-badge-sm" aria-hidden="true">
            {teamShort(card.team)}
          </span>
          {card.team}
          {card.status === "batting" && <span className="bat-pill">batting</span>}
        </h2>
        {card.status === "yet to bat" ? (
          <span className="muted">Yet to bat</span>
        ) : (
          <span className="team-card-total">
            {card.runs}/{card.wickets} <span className="muted small">({card.overs} ov)</span>
          </span>
        )}
      </div>
      {card.target !== null && card.status !== "yet to bat" && <p className="muted small">Target {card.target}</p>}

      {card.status === "yet to bat" ? (
        <>
          <h3 className="sub-heading">Playing XI</h3>
          <ol className="xi">
            {card.playingXI.map((name, i) => (
              <li key={name}>
                <span>{name}</span>
                <span className="muted small">{ROLE(i)}</span>
              </li>
            ))}
          </ol>
        </>
      ) : (
        <>
          <div className="table-scroll">
            <table className="stats">
              <caption className="sr-only">{card.team} batting</caption>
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
                    4s
                  </th>
                  <th scope="col" className="num">
                    6s
                  </th>
                  <th scope="col" className="num">
                    SR
                  </th>
                </tr>
              </thead>
              <tbody>
                {card.batting.map((r) => (
                  <tr key={r.name} className={r.state === "batting" ? "row-live" : undefined}>
                    <th scope="row">
                      {r.name}
                      {r.onStrike && <span aria-label=" on strike">*</span>}
                      <span className="dismissal">{r.dismissal}</span>
                    </th>
                    <td className="num strong">{r.runs}</td>
                    <td className="num">{r.balls}</td>
                    <td className="num">{r.fours}</td>
                    <td className="num">{r.sixes}</td>
                    <td className="num">{r.strikeRate === null ? "-" : r.strikeRate.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">
                    Extras
                    <span className="dismissal">
                      wd {card.extras.wides}, nb {card.extras.noballs}, b {card.extras.byes}, lb {card.extras.legbyes}
                    </span>
                  </th>
                  <td className="num strong">{card.extras.total}</td>
                  <td colSpan={4} />
                </tr>
                <tr>
                  <th scope="row">Total</th>
                  <td className="num strong">{card.runs}</td>
                  <td colSpan={4} className="muted small">
                    {card.wickets} wkts, {card.overs} ov, rate {card.runRate.toFixed(2)}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>

          {card.yetToBat.length > 0 && (
            <p className="small">
              <strong>Yet to bat:</strong> <span className="muted">{card.yetToBat.join(", ")}</span>
            </p>
          )}

          {card.fallOfWickets.length > 0 && (
            <>
              <h3 className="sub-heading">Fall of wickets</h3>
              <p className="small muted">
                {card.fallOfWickets.map((f) => `${f.runs}-${f.wicket} (${f.batter}, ${f.overs} ov)`).join(" · ")}
              </p>
            </>
          )}

          <h3 className="sub-heading">Bowling</h3>
          <div className="table-scroll">
            <table className="stats">
              <caption className="sr-only">Bowling against {card.team}</caption>
              <thead>
                <tr>
                  <th scope="col">Bowler</th>
                  <th scope="col" className="num">
                    O
                  </th>
                  <th scope="col" className="num">
                    R
                  </th>
                  <th scope="col" className="num">
                    W
                  </th>
                  <th scope="col" className="num">
                    Econ
                  </th>
                </tr>
              </thead>
              <tbody>
                {card.bowling.map((b) => (
                  <tr key={b.name}>
                    <th scope="row">{b.name}</th>
                    <td className="num">{b.overs}</td>
                    <td className="num">{b.runs}</td>
                    <td className="num strong">{b.wickets}</td>
                    <td className="num">{b.economy === null ? "-" : b.economy.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
