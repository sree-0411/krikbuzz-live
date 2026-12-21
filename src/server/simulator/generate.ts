import type { Ball, ExtraType } from "@/lib/cricket/types";
import type { InningsState } from "@/lib/cricket/state";

export type Rng = () => number; // returns a number from 0 up to (not including) 1

// A small seeded random generator, so tests can replay exactly the same match.
export function seededRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: Rng, options: [T, number][]): T {
  const total = options.reduce((sum, [, w]) => sum + w, 0);
  let roll = rng() * total;
  for (const [value, weight] of options) {
    roll -= weight;
    if (roll < 0) return value;
  }
  return options[options.length - 1][0];
}

type Outcome = "dot" | "1" | "2" | "3" | "4" | "6" | "wicket" | "wide" | "noball" | "bye" | "legbye";

// Roughly how a T20 over goes. The weights only need to look believable.
const OUTCOMES: [Outcome, number][] = [
  ["dot", 31],
  ["1", 30],
  ["2", 8],
  ["3", 1],
  ["4", 12],
  ["6", 6],
  ["wicket", 4.5],
  ["wide", 4],
  ["noball", 1.2],
  ["bye", 0.8],
  ["legbye", 1.5],
];

const WICKET_KINDS: [string, number][] = [
  ["caught", 55],
  ["bowled", 20],
  ["lbw", 12],
  ["run out", 8],
  ["stumped", 5],
];

// The next delivery of an innings (without its seq number, which the database gives out).
export function generateBall(state: InningsState, rng: Rng): Omit<Ball, "seq" | "commentary"> {
  const outcome = pick(rng, OUTCOMES);

  let runs = 0;
  let extraType: ExtraType | null = null;
  let extraRuns = 0;
  let isLegal = true;
  let isWicket = false;
  let wicketKind: string | null = null;

  switch (outcome) {
    case "1":
    case "2":
    case "3":
    case "4":
    case "6":
      runs = Number(outcome);
      break;
    case "wicket":
      isWicket = true;
      wicketKind = pick(rng, WICKET_KINDS);
      break;
    case "wide":
      extraType = "wide";
      extraRuns = 1;
      isLegal = false;
      break;
    case "noball":
      extraType = "noball";
      extraRuns = 1;
      isLegal = false;
      runs = pick(rng, [[0, 35], [1, 30], [4, 20], [6, 15]]);
      break;
    case "bye":
    case "legbye":
      extraType = outcome;
      extraRuns = 1;
      break;
  }

  // ball number inside the over, counting legal balls only
  const legalAfter = state.legalBalls + (isLegal ? 1 : 0);
  const over = Math.floor(state.legalBalls / 6);

  return {
    innings: state.innings,
    over,
    ballInOver: legalAfter - over * 6,
    batsman: state.striker,
    bowler: state.bowler,
    runs,
    extraType,
    extraRuns,
    isLegal,
    isWicket,
    wicketKind,
  };
}
