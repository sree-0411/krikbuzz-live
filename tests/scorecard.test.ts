import { describe, expect, it } from "vitest";
import { buildScorecard, currentPartnership, gameOf, gameResult, projectedScore, runsPerOver } from "@/lib/cricket/scorecard";
import { computeScoreboard } from "@/lib/cricket/scoreboard";
import { nextInningsState } from "@/lib/cricket/state";
import { squadFor } from "@/lib/cricket/teams";
import type { Ball, MatchInfo } from "@/lib/cricket/types";
import { generateBall, seededRng } from "@/server/simulator/generate";

const match: MatchInfo = { id: "t", teamA: "India", teamB: "Australia", oversLimit: 20 };

// Bowls `count` balls with the real simulator rules, from a seeded random source.
function simulate(count: number, seed = 7, start: Ball[] = []): Ball[] {
  const rng = seededRng(seed);
  const balls = [...start];
  for (let i = 0; i < count; i++) {
    const state = nextInningsState(match, balls);
    balls.push({ ...generateBall(state, rng), seq: balls.length + 1, commentary: null });
  }
  return balls;
}

describe("gameOf", () => {
  it("pairs innings into games", () => {
    expect(gameOf(1)).toEqual({ game: 1, first: 1, second: 2 });
    expect(gameOf(2)).toEqual({ game: 1, first: 1, second: 2 });
    expect(gameOf(3)).toEqual({ game: 2, first: 3, second: 4 });
  });
});

describe("buildScorecard", () => {
  it("before a ball is bowled, shows both playing XIs and nobody batting", () => {
    const sc = buildScorecard(match, []);
    expect(sc.cards.map((c) => c.status)).toEqual(["yet to bat", "yet to bat"]);
    expect(sc.cards[0].playingXI).toEqual(squadFor("India"));
    expect(sc.cards[1].playingXI).toEqual(squadFor("Australia"));
    expect(sc.cards[0].batting).toEqual([]);
  });

  it("during the first innings: the batting side's card adds up, the other side is yet to bat", () => {
    const balls = simulate(40);
    const sb = computeScoreboard(match, balls);
    const [india, australia] = buildScorecard(match, balls).cards;

    expect(india.status).toBe("batting");
    expect(australia.status).toBe("yet to bat");
    expect(australia.playingXI).toHaveLength(11);
    expect([india.runs, india.wickets, india.overs]).toEqual([sb.runs, sb.wickets, sb.overs]);

    // every run is either a batter's or an extra
    const batRuns = india.batting.reduce((n, r) => n + r.runs, 0);
    expect(batRuns + india.extras.total).toBe(india.runs);
    // the bowlers conceded everything except byes and leg byes
    const conceded = india.bowling.reduce((n, r) => n + r.runs, 0);
    expect(conceded).toBe(india.runs - india.extras.byes - india.extras.legbyes);
    // one row per batter who came in, the rest yet to bat, nobody twice
    expect(india.batting.length + india.yetToBat.length).toBe(11);
    expect(india.batting).toHaveLength(2 + india.wickets);
    expect(india.batting.filter((r) => r.state === "out")).toHaveLength(india.wickets);
    // exactly the two batters at the crease are "batting", one of them on strike
    const atCrease = india.batting.filter((r) => r.state === "batting");
    expect(atCrease.map((r) => r.name).sort()).toEqual([sb.striker, sb.nonStriker].sort());
    expect(india.batting.filter((r) => r.onStrike).map((r) => r.name)).toEqual([sb.striker]);
    expect(india.fallOfWickets).toHaveLength(india.wickets);
  });

  it("in the chase: both cards are filled, the second has the target and the first is done", () => {
    const balls = simulate(170);
    const sb = computeScoreboard(match, balls);
    expect(sb.innings).toBe(2);
    const [first, second] = buildScorecard(match, balls).cards;
    expect(first.status).toBe("done");
    expect(first.batting.some((r) => r.state === "batting")).toBe(false); // a finished innings has no one "batting"
    expect(second.status).toBe(sb.finished ? "done" : "batting");
    expect(second.target).toBe(first.runs + 1);
    expect([second.runs, second.wickets]).toEqual([sb.runs, sb.wickets]);
  });

  it("in a new game, shows only that game (the old one's balls are ignored)", () => {
    let balls = simulate(170);
    while (computeScoreboard(match, balls).innings < 3) balls = simulate(1, balls.length, balls);
    const sc = buildScorecard(match, balls);
    expect(sc.game).toBe(2);
    expect(sc.cards.map((c) => c.innings)).toEqual([3, 4]);
    expect(sc.cards[1].status).toBe("yet to bat");
  });

  it("describes a dismissal with its bowler", () => {
    const balls = simulate(60);
    const outs = buildScorecard(match, balls).cards[0].batting.filter((r) => r.state === "out");
    expect(outs.length).toBeGreaterThan(0);
    for (const r of outs) expect(r.dismissal).toMatch(/^(run out|b .+|lbw b .+|\w[\w ]* \(b .+\))$/);
  });
});

describe("runsPerOver", () => {
  it("adds up to the innings total, one bar per over started", () => {
    const balls = simulate(55);
    const sb = computeScoreboard(match, balls);
    const bars = runsPerOver(balls, 1);
    expect(bars.reduce((n, b) => n + b.runs, 0)).toBe(sb.runs);
    expect(bars.reduce((n, b) => n + b.wickets, 0)).toBe(sb.wickets);
    expect(bars.map((b) => b.over)).toEqual(Array.from({ length: bars.length }, (_, i) => i + 1));
  });
});

describe("currentPartnership and projectedScore", () => {
  it("counts the stand since the last wicket, between the two batters at the crease", () => {
    const balls = simulate(50);
    const sb = computeScoreboard(match, balls);
    const p = currentPartnership(match, balls, sb.innings);
    expect(p.batters.sort()).toEqual([sb.striker, sb.nonStriker].sort());
    expect(p.runs).toBeLessThanOrEqual(sb.runs);
    expect(p.balls).toBeLessThanOrEqual(sb.legalBalls);
  });

  it("projects only after the first over, at the current rate", () => {
    expect(projectedScore(10, 5, 20)).toBeNull();
    expect(projectedScore(60, 60, 20)).toBe(120); // 6 an over for 20 overs
  });
});

describe("gameResult", () => {
  it("says nothing until the chase is over, then who won and by how much", () => {
    let balls = simulate(170);
    expect(gameResult(buildScorecard(match, balls))).toBeNull(); // still being played
    while (!computeScoreboard(match, balls).finished || computeScoreboard(match, balls).innings < 2)
      balls = simulate(1, balls.length, balls);
    const sc = buildScorecard(match, balls);
    const [first, second] = sc.cards;
    const result = gameResult(sc)!;
    if (second.runs >= second.target!) expect(result).toBe(`${second.team} won by ${10 - second.wickets} wicket${10 - second.wickets === 1 ? "" : "s"}`);
    else if (second.runs === first.runs) expect(result).toBe("Match tied");
    else expect(result).toMatch(new RegExp(`^${first.team} won by ${first.runs - second.runs} runs?$`));
  });
});
