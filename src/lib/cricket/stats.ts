import type { Ball } from "./types";
import { formatOvers } from "./scoreboard";

// Facts worked out from stored balls. These are what "Ask the match" and the innings summary are built from,
// so every number the app says about a match comes from here and nowhere else.

export interface BatterLine {
  name: string;
  runs: number;
  balls: number; // balls faced (a wide is not faced)
  fours: number;
  sixes: number;
  out: boolean;
  wicketKind: string | null;
}

const isBatRun = (b: Ball) => b.extraType === null || b.extraType === "noball"; // runs off the bat count, byes do not

export function batterStats(balls: Ball[]): BatterLine[] {
  const lines = new Map<string, BatterLine>();
  for (const b of balls) {
    let line = lines.get(b.batsman);
    if (!line) lines.set(b.batsman, (line = { name: b.batsman, runs: 0, balls: 0, fours: 0, sixes: 0, out: false, wicketKind: null }));
    if (b.extraType !== "wide") line.balls += 1;
    line.runs += b.runs;
    if (isBatRun(b) && b.runs === 4) line.fours += 1;
    if (isBatRun(b) && b.runs === 6) line.sixes += 1;
    if (b.isWicket) {
      line.out = true;
      line.wicketKind = b.wicketKind;
    }
  }
  return [...lines.values()].sort((a, b) => b.runs - a.runs || a.balls - b.balls || a.name.localeCompare(b.name));
}

export interface BowlerLine {
  name: string;
  legalBalls: number;
  overs: string;
  runs: number; // runs conceded: off the bat, wides and no-balls (byes and leg byes are not charged to the bowler)
  wickets: number; // a run out is not the bowler's wicket
}

export function bowlerStats(balls: Ball[]): BowlerLine[] {
  const lines = new Map<string, BowlerLine>();
  for (const b of balls) {
    let line = lines.get(b.bowler);
    if (!line) lines.set(b.bowler, (line = { name: b.bowler, legalBalls: 0, overs: "0.0", runs: 0, wickets: 0 }));
    if (b.isLegal) line.legalBalls += 1;
    line.runs += b.runs + (b.extraType === "wide" || b.extraType === "noball" ? b.extraRuns : 0);
    if (b.isWicket && b.wicketKind !== "run out") line.wickets += 1;
  }
  for (const line of lines.values()) line.overs = formatOvers(line.legalBalls);
  return [...lines.values()].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs || a.name.localeCompare(b.name));
}

export function extrasBreakdown(balls: Ball[]) {
  const out = { wides: 0, noballs: 0, byes: 0, legbyes: 0, total: 0 };
  for (const b of balls) {
    if (!b.extraType) continue;
    out.total += b.extraRuns;
    if (b.extraType === "wide") out.wides += b.extraRuns;
    else if (b.extraType === "noball") out.noballs += b.extraRuns;
    else if (b.extraType === "bye") out.byes += b.extraRuns;
    else out.legbyes += b.extraRuns;
  }
  return out;
}

export function boundaryCount(balls: Ball[]) {
  let fours = 0;
  let sixes = 0;
  for (const b of balls) {
    if (!isBatRun(b)) continue;
    if (b.runs === 4) fours += 1;
    if (b.runs === 6) sixes += 1;
  }
  return { fours, sixes };
}

// Every delivery of one over, and what it added up to (bat runs plus extras).
export function overSummary(balls: Ball[], innings: number, over: number) {
  const inOver = balls.filter((b) => b.innings === innings && b.over === over);
  const legal = inOver.filter((b) => b.isLegal).length;
  return { balls: inOver, runs: inOver.reduce((sum, b) => sum + b.runs + b.extraRuns, 0), legal, complete: legal >= 6 };
}

// The highest-numbered over that has all six legal balls, or null if none has finished.
export function lastCompletedOver(balls: Ball[], innings: number): number | null {
  const overs = [...new Set(balls.filter((b) => b.innings === innings).map((b) => b.over))].sort((a, b) => b - a);
  for (const o of overs) if (overSummary(balls, innings, o).complete) return o;
  return null;
}

export function lastWicket(balls: Ball[]): Ball | null {
  return [...balls].reverse().find((b) => b.isWicket) ?? null;
}
