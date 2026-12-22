import type { Ball, MatchInfo } from "./types";
import { replayInnings, targetFor } from "./state";
import { formatOvers } from "./scoreboard";
import { batterStats, boundaryCount, bowlerStats, extrasBreakdown, overSummary } from "./stats";

// The facts of a finished innings and its three highlights, worked out from stored balls.
// A language model may later turn these into a nicer paragraph, but it is only ever given THIS text.
export interface InningsFacts {
  innings: number;
  team: string;
  runs: number;
  wickets: number;
  overs: string;
  target: number | null;
  result: string | null; // only for a chase
  finished: boolean;
  highlights: string[]; // always up to 3
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// `balls` must hold this innings and the one before it (an even innings needs it for the target).
export function inningsFacts(match: MatchInfo, innings: number, balls: Ball[]): InningsFacts {
  const target = targetFor(match, innings, balls);
  const state = replayInnings(match, innings, balls, target);
  const mine = balls.filter((b) => b.innings === innings);

  let result: string | null = null;
  if (target !== null && state.finished) {
    if (state.runs >= target) result = `chased down the target of ${target} with ${plural(10 - state.wickets, "wicket")} in hand`;
    else if (state.runs === target - 1) result = `finished level with the first innings, so the match was tied`;
    else result = `fell short of the target of ${target} by ${plural(target - 1 - state.runs, "run")}`;
  }

  const candidates: string[] = [];

  const top = batterStats(mine)[0];
  if (top && top.runs > 0) {
    const bounds = top.fours + top.sixes > 0 ? ` (${plural(top.fours, "four")}, ${plural(top.sixes, "six", "sixes")})` : "";
    candidates.push(`${top.name} top-scored with ${plural(top.runs, "run")} off ${plural(top.balls, "ball")}${bounds}.`);
  }

  const bowlers = bowlerStats(mine);
  const wicketTaker = bowlers.find((b) => b.wickets > 0);
  if (wicketTaker) {
    candidates.push(`${wicketTaker.name} was the pick of the bowlers with ${plural(wicketTaker.wickets, "wicket")} for ${plural(wicketTaker.runs, "run")} in ${wicketTaker.overs} overs.`);
  } else {
    const tight = bowlers.filter((b) => b.legalBalls >= 6).sort((a, b) => a.runs / a.legalBalls - b.runs / b.legalBalls)[0];
    if (tight) candidates.push(`${tight.name} was the most economical bowler, conceding ${plural(tight.runs, "run")} in ${tight.overs} overs.`);
  }

  const overNumbers = [...new Set(mine.map((b) => b.over))];
  const costliest = overNumbers
    .map((o) => ({ over: o, ...overSummary(mine, innings, o) }))
    .filter((o) => o.complete)
    .sort((a, b) => b.runs - a.runs || a.over - b.over)[0];
  if (costliest) candidates.push(`Over ${costliest.over + 1} was the most expensive, going for ${plural(costliest.runs, "run")}.`);

  const bounds = boundaryCount(mine);
  candidates.push(
    bounds.fours + bounds.sixes > 0
      ? `The innings had ${plural(bounds.fours, "four")} and ${plural(bounds.sixes, "six", "sixes")}.`
      : "Not a single boundary was hit in this innings.",
  );

  const extras = extrasBreakdown(mine);
  if (extras.total > 0) candidates.push(`${plural(extras.total, "extra")} were conceded (${plural(extras.wides, "wide")}, ${plural(extras.noballs, "no-ball")}).`);

  return {
    innings,
    team: state.battingTeam,
    runs: state.runs,
    wickets: state.wickets,
    overs: formatOvers(state.legalBalls),
    target,
    result,
    finished: state.finished,
    highlights: candidates.slice(0, 3),
  };
}

// The plain-words recap that always works, with no AI at all.
export function templateRecap(f: InningsFacts): string {
  const head = `${f.team} finished on ${f.runs}/${f.wickets} in ${f.overs} overs${f.result ? ` and ${f.result}` : ""}.`;
  return [head, ...f.highlights].join(" ");
}
