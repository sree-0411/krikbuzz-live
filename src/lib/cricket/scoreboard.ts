import type { Ball, MatchInfo } from "./types";
import { currentInnings, replayInnings } from "./state";

export interface InningsSummary {
  innings: number;
  team: string;
  runs: number;
  wickets: number;
  overs: string;
}

export interface Scoreboard {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  overs: string; // "12.3" means 12 overs and 3 legal balls
  legalBalls: number;
  runRate: number;
  target: number | null;
  runsNeeded: number | null;
  ballsRemaining: number;
  requiredRate: number | null;
  striker: string;
  nonStriker: string;
  bowler: string;
  finished: boolean;
  previous: InningsSummary | null; // the innings before this one in the same game
}

// 14 legal balls -> "2.2". Only legal balls count, wides and no-balls never do.
export function formatOvers(legalBalls: number): string {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

export function runRate(runs: number, legalBalls: number): number {
  return legalBalls === 0 ? 0 : Math.round(((runs * 6) / legalBalls) * 100) / 100;
}

// Needs the balls of the current innings and the one before it (older balls are ignored).
export function computeScoreboard(match: MatchInfo, balls: Ball[]): Scoreboard {
  const s = currentInnings(match, balls);
  const ballsLeft = Math.max(0, match.oversLimit * 6 - s.legalBalls);
  const runsNeeded = s.target === null ? null : Math.max(0, s.target - s.runs);

  let previous: InningsSummary | null = null;
  if (s.innings % 2 === 0) {
    const p = replayInnings(match, s.innings - 1, balls, null);
    previous = { innings: p.innings, team: p.battingTeam, runs: p.runs, wickets: p.wickets, overs: formatOvers(p.legalBalls) };
  }

  return {
    innings: s.innings,
    battingTeam: s.battingTeam,
    bowlingTeam: s.bowlingTeam,
    runs: s.runs,
    wickets: s.wickets,
    overs: formatOvers(s.legalBalls),
    legalBalls: s.legalBalls,
    runRate: runRate(s.runs, s.legalBalls),
    target: s.target,
    runsNeeded,
    ballsRemaining: ballsLeft,
    requiredRate: runsNeeded === null ? null : ballsLeft === 0 ? null : Math.round(((runsNeeded * 6) / ballsLeft) * 100) / 100,
    striker: s.striker,
    nonStriker: s.nonStriker,
    bowler: s.bowler,
    finished: s.finished,
    previous,
  };
}

// Short text for a ball, like "4", "W", "Wd", "1nb", "2lb".
// The same ball in words, for screen readers ("W" or "Wd" mean nothing read aloud).
export function ballSpoken(b: Pick<Ball, "runs" | "extraType" | "extraRuns" | "isWicket">): string {
  const runs = (n: number) => `${n} ${n === 1 ? "run" : "runs"}`;
  if (b.isWicket) return "wicket";
  switch (b.extraType) {
    case "wide":
      return b.extraRuns > 1 ? `wide, ${runs(b.extraRuns)}` : "wide";
    case "noball":
      return b.runs > 0 ? `no ball, ${runs(b.runs)} off the bat` : "no ball";
    case "bye":
      return `${runs(b.extraRuns)}, byes`;
    case "legbye":
      return `${runs(b.extraRuns)}, leg byes`;
    default:
      if (b.runs === 0) return "dot ball";
      if (b.runs === 4) return "four";
      if (b.runs === 6) return "six";
      return runs(b.runs);
  }
}

export function ballLabel(b: Pick<Ball, "runs" | "extraType" | "extraRuns" | "isWicket">): string {
  if (b.isWicket) return "W";
  switch (b.extraType) {
    case "wide":
      return b.extraRuns > 1 ? `${b.extraRuns}wd` : "Wd";
    case "noball":
      return b.runs > 0 ? `${b.runs}nb` : "Nb";
    case "bye":
      return `${b.extraRuns}b`;
    case "legbye":
      return `${b.extraRuns}lb`;
    default:
      return String(b.runs);
  }
}
