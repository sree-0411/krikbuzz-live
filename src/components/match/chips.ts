import type { Ball, MatchInfo } from "@/lib/cricket/types";

// The colour class of a ball's chip (the label inside always says what happened, so colour is never alone).
export function chipClass(b: Pick<Ball, "isWicket" | "runs" | "extraType">): string {
  if (b.isWicket) return "chip-wicket";
  if (b.runs === 6 && b.extraType !== "bye" && b.extraType !== "legbye") return "chip-six";
  if (b.runs === 4 && b.extraType !== "bye" && b.extraType !== "legbye") return "chip-four";
  if (b.extraType) return "chip-extra";
  if (b.runs === 0) return "chip-dot";
  return "";
}

// The big moment worth celebrating on screen, if this ball was one.
export function burstOf(
  b: Pick<Ball, "isWicket" | "runs" | "extraType">,
): { kind: "wicket" | "six" | "four"; text: string } | null {
  if (b.isWicket) return { kind: "wicket", text: "WICKET!" };
  const offBat = b.extraType === null || b.extraType === "noball";
  if (offBat && b.runs === 6) return { kind: "six", text: "SIX!" };
  if (offBat && b.runs === 4) return { kind: "four", text: "FOUR!" };
  return null;
}

// Each team keeps one colour everywhere on the page (score, scorecard, chart): team A is 1, team B is 2.
export function teamSlot(match: Pick<MatchInfo, "teamA">, team: string): 1 | 2 {
  return team === match.teamA ? 1 : 2;
}

// "Australia" -> "AUS", "New Zealand" -> "NZ"
export function teamShort(team: string): string {
  const words = team.trim().split(/\s+/);
  return (words.length > 1 ? words.map((w) => w[0]).join("") : team.slice(0, 3)).toUpperCase();
}
