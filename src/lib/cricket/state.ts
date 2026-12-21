import type { Ball, MatchInfo } from "./types";
import { battingTeamFor, bowlersFor, bowlingTeamFor, squadFor } from "./teams";

// Where an innings stands right now. It is ALWAYS worked out from the stored balls,
// so after a server restart nothing is lost and nothing needs to be remembered.
export interface InningsState {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  over: number; // the over the NEXT ball belongs to
  striker: string;
  nonStriker: string;
  bowler: string; // who bowls the next ball
  target: number | null; // set only in an even innings (the chase)
  finished: boolean;
  nextBatterIdx: number;
  battingOrder: string[];
  bowlers: string[];
}

export const maxWickets = 10;

// How many runs the batters physically ran (this decides if they swap ends).
function runsRun(b: Ball): number {
  switch (b.extraType) {
    case "wide":
      return b.extraRuns - 1; // 1 of a wide's runs is the penalty, the rest were run
    case "bye":
    case "legbye":
      return b.extraRuns;
    default: // none or no-ball: runs off the bat
      return b.runs;
  }
}

export function startInnings(match: MatchInfo, innings: number, target: number | null): InningsState {
  const battingTeam = battingTeamFor(match, innings);
  const bowlingTeam = bowlingTeamFor(match, innings);
  const battingOrder = squadFor(battingTeam);
  const bowlers = bowlersFor(bowlingTeam);
  return {
    innings,
    battingTeam,
    bowlingTeam,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    over: 0,
    striker: battingOrder[0],
    nonStriker: battingOrder[1],
    bowler: bowlers[0],
    target,
    finished: false,
    nextBatterIdx: 2,
    battingOrder,
    bowlers,
  };
}

function isFinished(s: Pick<InningsState, "wickets" | "legalBalls" | "runs" | "target">, oversLimit: number) {
  return (
    s.wickets >= maxWickets ||
    s.legalBalls >= oversLimit * 6 ||
    (s.target !== null && s.runs >= s.target)
  );
}

export function applyBall(s: InningsState, b: Ball, match: MatchInfo): InningsState {
  const legalBalls = s.legalBalls + (b.isLegal ? 1 : 0);
  const wickets = s.wickets + (b.isWicket ? 1 : 0);
  const runs = s.runs + b.runs + b.extraRuns;

  let striker = s.striker;
  let nonStriker = s.nonStriker;
  let nextBatterIdx = s.nextBatterIdx;

  if (runsRun(b) % 2 === 1) [striker, nonStriker] = [nonStriker, striker];

  if (b.isWicket && nextBatterIdx < s.battingOrder.length) {
    const incoming = s.battingOrder[nextBatterIdx++];
    // the batter who faced the ball is out: put the new one in his place
    if (striker === b.batsman) striker = incoming;
    else nonStriker = incoming;
  }

  // end of an over: the batters swap ends
  if (b.isLegal && legalBalls % 6 === 0) [striker, nonStriker] = [nonStriker, striker];

  const over = Math.floor(legalBalls / 6);
  return {
    ...s,
    runs,
    wickets,
    legalBalls,
    over,
    striker,
    nonStriker,
    nextBatterIdx,
    bowler: s.bowlers[over % s.bowlers.length],
    finished: isFinished({ wickets, legalBalls, runs, target: s.target }, match.oversLimit),
  };
}

export function replayInnings(
  match: MatchInfo,
  innings: number,
  balls: Ball[],
  target: number | null,
): InningsState {
  return balls
    .filter((b) => b.innings === innings)
    .reduce((state, ball) => applyBall(state, ball, match), startInnings(match, innings, target));
}

// The state of whichever innings is being played (or has just finished).
// Needs the balls of the latest innings AND the one before it (for the chase target).
export function currentInnings(match: MatchInfo, balls: Ball[]): InningsState {
  if (balls.length === 0) return startInnings(match, 1, null);
  const latest = balls.reduce((max, b) => Math.max(max, b.innings), 1);
  const target = targetFor(match, latest, balls);
  return replayInnings(match, latest, balls, target);
}

// In an even innings, the target is one more than what the odd innings before it scored.
export function targetFor(match: MatchInfo, innings: number, balls: Ball[]): number | null {
  if (innings % 2 === 1) return null;
  const first = replayInnings(match, innings - 1, balls, null);
  return first.runs + 1;
}

// The innings to bowl next: the current one, or a fresh one if it just finished.
export function nextInningsState(match: MatchInfo, balls: Ball[]): InningsState {
  const current = currentInnings(match, balls);
  if (!current.finished) return current;
  const next = current.innings + 1;
  return startInnings(match, next, targetFor(match, next, balls));
}
