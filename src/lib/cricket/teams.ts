import type { MatchInfo } from "./types";

// Made-up squads for the simulated matches. Players 1-6 mostly bat, 7-11 bowl.
const SQUADS: Record<string, string[]> = {
  India: [
    "Aarav Sharma", "Rohan Verma", "Kabir Singh", "Ishaan Rao", "Vihaan Mehta", "Arjun Nair",
    "Dev Kapoor", "Yash Patel", "Nikhil Iyer", "Siddharth Das", "Tanmay Joshi",
  ],
  Australia: [
    "Jack Carter", "Liam Hughes", "Noah Bennett", "Ethan Walsh", "Mason Clarke", "Oliver Reid",
    "Lucas Murray", "Henry Fraser", "Callum Boyd", "Riley Stone", "Hayden Cole",
  ],
};

export function squadFor(team: string): string[] {
  return SQUADS[team] ?? Array.from({ length: 11 }, (_, i) => `${team} Player ${i + 1}`);
}

// Odd innings: team A bats. Even innings: team B bats. (So the demo match can keep playing new games.)
export function battingTeamFor(match: MatchInfo, innings: number): string {
  return innings % 2 === 1 ? match.teamA : match.teamB;
}
export function bowlingTeamFor(match: MatchInfo, innings: number): string {
  return innings % 2 === 1 ? match.teamB : match.teamA;
}

export function bowlersFor(team: string): string[] {
  return squadFor(team).slice(6); // five bowlers, they take the overs in turn
}
