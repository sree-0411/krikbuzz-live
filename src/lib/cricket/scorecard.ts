import type { Ball, MatchInfo } from "./types";
import { formatOvers, runRate } from "./scoreboard";
import { replayInnings, targetFor } from "./state";
import { bowlerStats, extrasBreakdown } from "./stats";
import { battingTeamFor, squadFor } from "./teams";

// The full scorecard of the game being played: one card per team, side by side on screen.
// Like everything else, it is worked out from the stored balls only.

export interface BattingRow {
  name: string;
  state: "batting" | "out" | "not out";
  onStrike: boolean;
  dismissal: string; // "b Ravi Patel", "caught (b Ravi Patel)", "run out", "not out", "batting"
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number | null; // null when no ball faced
}

export interface BowlingRow {
  name: string;
  overs: string;
  runs: number;
  wickets: number;
  economy: number | null;
}

export interface FallOfWicket {
  wicket: number; // 1st, 2nd...
  runs: number; // team total when it fell
  overs: string;
  batter: string;
}

export interface TeamCard {
  team: string;
  innings: number;
  status: "yet to bat" | "batting" | "done";
  runs: number;
  wickets: number;
  overs: string;
  runRate: number;
  target: number | null;
  batting: BattingRow[];
  yetToBat: string[];
  extras: { wides: number; noballs: number; byes: number; legbyes: number; total: number };
  bowling: BowlingRow[]; // the other side's bowlers in this innings
  fallOfWickets: FallOfWicket[];
  playingXI: string[];
}

export interface GameScorecard {
  game: number; // 1 for innings 1-2, 2 for innings 3-4...
  cards: [TeamCard, TeamCard]; // [team batting first, team batting second]
}

const strikeRate = (runs: number, balls: number) => (balls === 0 ? null : Math.round((runs * 10000) / balls) / 100);

function dismissalOf(b: Ball): string {
  const kind = (b.wicketKind ?? "out").toLowerCase();
  if (kind === "run out") return "run out";
  if (kind === "bowled") return `b ${b.bowler}`;
  if (kind === "lbw") return `lbw b ${b.bowler}`;
  return `${kind} (b ${b.bowler})`;
}

// The two innings that make up the game an innings belongs to.
export function gameOf(innings: number): { game: number; first: number; second: number } {
  const first = innings % 2 === 1 ? innings : innings - 1;
  return { game: (first + 1) / 2, first, second: first + 1 };
}

function teamCard(match: MatchInfo, innings: number, balls: Ball[], latest: number): TeamCard {
  const team = battingTeamFor(match, innings);
  const xi = squadFor(team);
  const mine = balls.filter((b) => b.innings === innings);
  const target = targetFor(match, innings, balls);
  const extras = extrasBreakdown(mine);

  if (innings > latest || mine.length === 0) {
    return {
      team, innings, status: "yet to bat", runs: 0, wickets: 0, overs: "0.0", runRate: 0, target: innings > latest && innings % 2 === 0 ? null : target,
      batting: [], yetToBat: xi, extras, bowling: [], fallOfWickets: [], playingXI: xi,
    };
  }

  const state = replayInnings(match, innings, balls, target);
  const status: TeamCard["status"] = state.finished ? "done" : "batting";

  // Who came in: the first `nextBatterIdx` players of the batting order (openers are 0 and 1).
  const cameIn = xi.slice(0, Math.min(state.nextBatterIdx, xi.length));
  const batting: BattingRow[] = cameIn.map((name) => {
    const faced = mine.filter((b) => b.batsman === name);
    const out = faced.find((b) => b.isWicket);
    const runs = faced.reduce((n, b) => n + b.runs, 0);
    const ballsFaced = faced.filter((b) => b.extraType !== "wide").length;
    const batRuns = faced.filter((b) => b.extraType === null || b.extraType === "noball");
    const inNow = !out && (name === state.striker || name === state.nonStriker);
    return {
      name,
      state: out ? "out" : status === "batting" && inNow ? "batting" : "not out",
      onStrike: status === "batting" && name === state.striker,
      dismissal: out ? dismissalOf(out) : status === "batting" && inNow ? "batting" : "not out",
      runs,
      balls: ballsFaced,
      fours: batRuns.filter((b) => b.runs === 4).length,
      sixes: batRuns.filter((b) => b.runs === 6).length,
      strikeRate: strikeRate(runs, ballsFaced),
    };
  });

  const fallOfWickets: FallOfWicket[] = [];
  let total = 0;
  let legal = 0;
  for (const b of mine) {
    total += b.runs + b.extraRuns;
    if (b.isLegal) legal += 1;
    if (b.isWicket) fallOfWickets.push({ wicket: fallOfWickets.length + 1, runs: total, overs: formatOvers(legal), batter: b.batsman });
  }

  return {
    team,
    innings,
    status,
    runs: state.runs,
    wickets: state.wickets,
    overs: formatOvers(state.legalBalls),
    runRate: runRate(state.runs, state.legalBalls),
    target,
    batting,
    yetToBat: xi.slice(cameIn.length),
    extras,
    bowling: bowlerStats(mine).map((l) => ({
      name: l.name,
      overs: l.overs,
      runs: l.runs,
      wickets: l.wickets,
      economy: l.legalBalls === 0 ? null : Math.round((l.runs * 600) / l.legalBalls) / 100,
    })),
    fallOfWickets,
    playingXI: xi,
  };
}

// `balls` must hold the game being played (both of its innings, if the second has started).
export function buildScorecard(match: MatchInfo, balls: Ball[]): GameScorecard {
  const latest = balls.reduce((max, b) => Math.max(max, b.innings), 1);
  const { game, first, second } = gameOf(latest);
  return { game, cards: [teamCard(match, first, balls, latest), teamCard(match, second, balls, latest)] };
}

export interface OverBar {
  over: number; // 1-based, as people say it
  runs: number;
  wickets: number;
}

// Runs (and wickets) in each over of one innings: the bars of a "Manhattan" chart.
export function runsPerOver(balls: Ball[], innings: number): OverBar[] {
  const bars = new Map<number, OverBar>();
  for (const b of balls) {
    if (b.innings !== innings) continue;
    const bar = bars.get(b.over) ?? { over: b.over + 1, runs: 0, wickets: 0 };
    bar.runs += b.runs + b.extraRuns;
    if (b.isWicket) bar.wickets += 1;
    bars.set(b.over, bar);
  }
  return [...bars.values()].sort((a, b) => a.over - b.over);
}

export interface Partnership {
  runs: number;
  balls: number; // legal balls
  batters: [string, string];
}

// The stand between the two batters at the crease: everything since the last wicket of this innings.
export function currentPartnership(match: MatchInfo, balls: Ball[], innings: number): Partnership {
  const mine = balls.filter((b) => b.innings === innings);
  const lastWicketAt = mine.findLastIndex((b) => b.isWicket);
  const since = mine.slice(lastWicketAt + 1);
  const state = replayInnings(match, innings, balls, targetFor(match, innings, balls));
  return {
    runs: since.reduce((n, b) => n + b.runs + b.extraRuns, 0),
    balls: since.filter((b) => b.isLegal).length,
    batters: [state.striker, state.nonStriker],
  };
}

// Where the innings ends up if the current run rate holds for the remaining overs.
// Labelled as a projection on screen: it is plain arithmetic, not a forecast.
export function projectedScore(runs: number, legalBalls: number, oversLimit: number): number | null {
  if (legalBalls < 6) return null; // too early to say anything useful
  return Math.round((runs / legalBalls) * oversLimit * 6);
}

// How the game ended, once the chase is over (null while it is still being played).
export function gameResult(sc: GameScorecard): string | null {
  const [first, second] = sc.cards;
  if (second.status !== "done" || second.target === null) return null;
  if (second.runs >= second.target) {
    const left = 10 - second.wickets;
    return `${second.team} won by ${left} wicket${left === 1 ? "" : "s"}`;
  }
  const margin = second.target - 1 - second.runs;
  return margin === 0 ? "Match tied" : `${first.team} won by ${margin} run${margin === 1 ? "" : "s"}`;
}
