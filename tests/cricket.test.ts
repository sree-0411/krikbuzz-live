import { describe, expect, it } from "vitest";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import { computeScoreboard, formatOvers, runRate, ballLabel, ballSpoken } from "@/lib/cricket/scoreboard";
import { applyBall, currentInnings, nextInningsState, replayInnings, startInnings } from "@/lib/cricket/state";
import { generateBall, seededRng } from "@/server/simulator/generate";

const match: MatchInfo = { id: "t", teamA: "India", teamB: "Australia", oversLimit: 20 };

let seqCounter = 0;
function ball(over: Partial<Ball> = {}): Ball {
  seqCounter += 1;
  return {
    seq: seqCounter, innings: 1, over: 0, ballInOver: 1, batsman: "A", bowler: "B",
    runs: 0, extraType: null, extraRuns: 0, isLegal: true, isWicket: false, wicketKind: null, commentary: null,
    ...over,
  };
}

// Builds a list of consecutive balls the way the simulator would, so the numbering is right.
function play(specs: Partial<Ball>[], innings = 1, balls: Ball[] = []): Ball[] {
  let state = replayInnings(match, innings, balls, innings % 2 === 0 ? 0 : null);
  if (balls.length === 0) state = startInnings(match, innings, null);
  const out: Ball[] = [...balls];
  for (const spec of specs) {
    const legal = spec.isLegal ?? true;
    const over = Math.floor(state.legalBalls / 6);
    const b = ball({
      innings, over, batsman: state.striker, bowler: state.bowler,
      ballInOver: state.legalBalls + (legal ? 1 : 0) - over * 6, ...spec,
    });
    out.push(b);
    state = applyBall(state, b, match);
  }
  return out;
}

const dots = (n: number): Partial<Ball>[] => Array.from({ length: n }, () => ({}));

describe("overs and run rate", () => {
  it("formats overs from legal balls", () => {
    expect(formatOvers(0)).toBe("0.0");
    expect(formatOvers(5)).toBe("0.5");
    expect(formatOvers(6)).toBe("1.0");
    expect(formatOvers(75)).toBe("12.3");
  });

  it("calculates run rate to two decimals, and 0 before the first ball", () => {
    expect(runRate(0, 0)).toBe(0);
    expect(runRate(7, 6)).toBe(7);
    expect(runRate(50, 36)).toBe(8.33);
  });
});

describe("scoreboard counts every ball correctly", () => {
  it("counts bat runs, wickets and legal balls", () => {
    const balls = play([{ runs: 4 }, { runs: 1 }, { isWicket: true, wicketKind: "bowled" }, {}, { runs: 6 }]);
    const sb = computeScoreboard(match, balls);
    expect(sb).toMatchObject({ runs: 11, wickets: 1, overs: "0.5", legalBalls: 5 });
  });

  it("a wide adds a run but is NOT a legal ball", () => {
    const sb = computeScoreboard(match, play([{ extraType: "wide", extraRuns: 1, isLegal: false }, { runs: 1 }]));
    expect(sb).toMatchObject({ runs: 2, legalBalls: 1, overs: "0.1" });
  });

  it("a no-ball adds a penalty run plus bat runs and is not a legal ball", () => {
    const sb = computeScoreboard(match, play([{ extraType: "noball", extraRuns: 1, runs: 4, isLegal: false }]));
    expect(sb).toMatchObject({ runs: 5, legalBalls: 0, overs: "0.0" });
  });

  it("byes and leg byes count as team runs and as legal balls", () => {
    const sb = computeScoreboard(match, play([{ extraType: "bye", extraRuns: 2 }, { extraType: "legbye", extraRuns: 1 }]));
    expect(sb).toMatchObject({ runs: 3, legalBalls: 2 });
  });

  it("an over needs exactly 6 legal balls, extras do not end it early", () => {
    const wide = { extraType: "wide" as const, extraRuns: 1, isLegal: false };
    const sb = computeScoreboard(match, play([...dots(3), wide, wide, ...dots(2)]));
    expect(sb.overs).toBe("0.5");
    const done = play([...dots(3), wide, wide, ...dots(3)]);
    expect(computeScoreboard(match, done)).toMatchObject({ overs: "1.0", runs: 2 });
    // ball numbers inside the over never go past 6
    expect(Math.max(...done.map((b) => b.ballInOver))).toBe(6);
    expect(done.every((b) => b.over === 0)).toBe(true);
  });

  it("the next ball after six legal balls belongs to over 1", () => {
    const balls = play(dots(7));
    expect(balls[6].over).toBe(1);
    expect(balls[6].ballInOver).toBe(1);
  });
});

describe("batters and bowlers", () => {
  it("odd runs swap the batters, and the end of an over swaps them again", () => {
    const start = startInnings(match, 1, null);
    const [first, second] = [start.striker, start.nonStriker];
    const afterSingle = applyBall(start, ball({ batsman: first, runs: 1 }), match);
    expect(afterSingle.striker).toBe(second);
    const afterFour = applyBall(start, ball({ batsman: first, runs: 4 }), match);
    expect(afterFour.striker).toBe(first);

    const overOfDots = play(dots(6));
    const st = replayInnings(match, 1, overOfDots, null);
    expect(st.striker).toBe(second); // dots all over, then the end-of-over swap
  });

  it("a wicket brings in the next batter and the bowler changes each over", () => {
    const balls = play([{ isWicket: true, wicketKind: "bowled" }, ...dots(5)]);
    const st = replayInnings(match, 1, balls, null);
    expect(st.wickets).toBe(1);
    expect(st.nextBatterIdx).toBe(3);
    expect(balls[0].bowler).not.toBe(st.bowler);
  });
});

describe("innings and chase", () => {
  it("ends after 10 wickets", () => {
    const wickets = Array.from({ length: 10 }, () => ({ isWicket: true, wicketKind: "bowled" }));
    const st = currentInnings(match, play(wickets));
    expect(st.finished).toBe(true);
    expect(st.wickets).toBe(10);
  });

  it("ends after the overs run out", () => {
    const short: MatchInfo = { ...match, oversLimit: 1 };
    const balls: Ball[] = [];
    let state = startInnings(short, 1, null);
    for (let i = 0; i < 6; i++) {
      const b = ball({ over: 0, ballInOver: i + 1, batsman: state.striker, bowler: state.bowler });
      balls.push(b);
      state = applyBall(state, b, short);
    }
    expect(currentInnings(short, balls).finished).toBe(true);
  });

  it("sets the target from the first innings and shows what is still needed", () => {
    const first = play([{ runs: 6 }, { runs: 6 }, { runs: 6 }], 1);
    const all = play([{ runs: 4 }, { runs: 1 }], 2, first);
    const sb = computeScoreboard(match, all);
    expect(sb.innings).toBe(2);
    expect(sb.battingTeam).toBe("Australia");
    expect(sb.target).toBe(19);
    expect(sb.runsNeeded).toBe(14);
    expect(sb.ballsRemaining).toBe(118);
    expect(sb.previous).toMatchObject({ team: "India", runs: 18, overs: "0.3" });
  });

  it("the chase ends as soon as the target is reached", () => {
    const first = play([{ runs: 4 }], 1);
    const all = play([{ runs: 6 }], 2, first);
    expect(currentInnings(match, all).finished).toBe(true);
    // the next ball to bowl is the start of innings 3, a fresh game for India
    const next = nextInningsState(match, all);
    expect(next).toMatchObject({ innings: 3, battingTeam: "India", runs: 0, target: null });
  });
});

describe("ball labels", () => {
  it("makes short labels", () => {
    expect(ballLabel({ runs: 4, extraType: null, extraRuns: 0, isWicket: false })).toBe("4");
    expect(ballLabel({ runs: 0, extraType: null, extraRuns: 0, isWicket: true })).toBe("W");
    expect(ballLabel({ runs: 0, extraType: "wide", extraRuns: 1, isWicket: false })).toBe("Wd");
    expect(ballLabel({ runs: 4, extraType: "noball", extraRuns: 1, isWicket: false })).toBe("4nb");
  });
});

describe("simulated matches always follow the rules", () => {
  it("plays three whole innings with consistent numbering", () => {
    const rng = seededRng(42);
    const balls: Ball[] = [];
    let seq = 0;
    for (let i = 0; i < 900; i++) {
      const state = nextInningsState(match, balls.filter((b) => b.innings >= (balls.at(-1)?.innings ?? 1) - 1));
      const generated = generateBall(state, rng);
      balls.push({ ...generated, seq: ++seq, commentary: null });
    }

    expect(new Set(balls.map((b) => b.seq)).size).toBe(balls.length);
    expect(Math.max(...balls.map((b) => b.innings))).toBeGreaterThanOrEqual(3);

    const lastInnings = Math.max(...balls.map((b) => b.innings));
    for (const innings of new Set(balls.map((b) => b.innings))) {
      const inn = balls.filter((b) => b.innings === innings);
      if (innings < lastInnings) {
        // an innings that is over must have ended for a real reason, and nothing was bowled after
        const target = innings % 2 === 0 ? replayInnings(match, innings - 1, balls, null).runs + 1 : null;
        const end = replayInnings(match, innings, balls, target);
        expect(end.finished).toBe(true);
        expect(end.wickets >= 10 || end.legalBalls >= 120 || (target !== null && end.runs >= target)).toBe(true);
      }
      const legal = inn.filter((b) => b.isLegal).length;
      const wickets = inn.filter((b) => b.isWicket).length;
      expect(legal).toBeLessThanOrEqual(120);
      expect(wickets).toBeLessThanOrEqual(10);
      // no wicket on a wide or a no-ball
      expect(inn.every((b) => !(b.isWicket && !b.isLegal))).toBe(true);
      // every over has at most 6 legal balls, numbered 1 to 6
      for (let o = 0; o < 20; o++) {
        const ov = inn.filter((b) => b.over === o && b.isLegal);
        expect(ov.length).toBeLessThanOrEqual(6);
      }
      expect(inn.every((b) => b.ballInOver >= 0 && b.ballInOver <= 6)).toBe(true);
    }
  });

  it("is repeatable with the same seed", () => {
    const run = (seed: number) => {
      const rng = seededRng(seed);
      const state = startInnings(match, 1, null);
      return Array.from({ length: 10 }, () => generateBall(state, rng));
    };
    expect(run(7)).toEqual(run(7));
    expect(run(7)).not.toEqual(run(8));
  });
});

describe("merging balls on a phone", () => {
  const mk = (seq: number, innings = 1, extra: object = {}) => ({ seq, innings, ...extra });

  it("keeps balls in order and removes duplicates", async () => {
    const { mergeBalls } = await import("@/lib/cricket/merge");
    const merged = mergeBalls([mk(1), mk(2), mk(3)], [mk(3), mk(5), mk(4)]);
    expect(merged.map((b) => b.seq)).toEqual([1, 2, 3, 4, 5]);
  });

  it("the newer copy of a ball wins (e.g. when its commentary arrives)", async () => {
    const { mergeBalls } = await import("@/lib/cricket/merge");
    const merged = mergeBalls([mk(1, 1, { commentary: null })], [mk(1, 1, { commentary: "SIX!" })]);
    expect(merged).toEqual([{ seq: 1, innings: 1, commentary: "SIX!" }]);
  });

  it("drops balls older than the previous innings", async () => {
    const { mergeBalls } = await import("@/lib/cricket/merge");
    const merged = mergeBalls([mk(1, 1), mk(2, 2)], [mk(3, 3)]);
    expect(merged.map((b) => b.innings)).toEqual([2, 3]);
  });
});

describe("ball chips read aloud", () => {
  const ball = (o: Partial<{ runs: number; extraType: "wide" | "noball" | "bye" | "legbye" | null; extraRuns: number; isWicket: boolean }>) => ({
    runs: 0, extraType: null, extraRuns: 0, isWicket: false, ...o,
  });
  it("says each kind of ball in words", () => {
    expect(ballSpoken(ball({}))).toBe("dot ball");
    expect(ballSpoken(ball({ runs: 1 }))).toBe("1 run");
    expect(ballSpoken(ball({ runs: 2 }))).toBe("2 runs");
    expect(ballSpoken(ball({ runs: 4 }))).toBe("four");
    expect(ballSpoken(ball({ runs: 6 }))).toBe("six");
    expect(ballSpoken(ball({ isWicket: true }))).toBe("wicket");
    expect(ballSpoken(ball({ extraType: "wide", extraRuns: 1 }))).toBe("wide");
    expect(ballSpoken(ball({ extraType: "wide", extraRuns: 5 }))).toBe("wide, 5 runs");
    expect(ballSpoken(ball({ extraType: "noball", extraRuns: 1, runs: 4 }))).toBe("no ball, 4 runs off the bat");
    expect(ballSpoken(ball({ extraType: "legbye", extraRuns: 2 }))).toBe("2 runs, leg byes");
  });
});
