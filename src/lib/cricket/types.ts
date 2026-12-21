// Plain cricket data shapes, shared by the server and the screens.
export type ExtraType = "wide" | "noball" | "bye" | "legbye";

export interface Ball {
  seq: number; // 1, 2, 3 ... for the whole match, never repeats, never goes back
  innings: number; // 1, 2, 3 ... (the demo match keeps going: 3 = a new game's first innings)
  over: number; // 0-based over number inside the innings
  ballInOver: number; // legal balls bowled in this over so far, after this delivery (0 to 6)
  batsman: string; // the batter who faced it
  bowler: string;
  runs: number; // runs off the bat
  extraType: ExtraType | null;
  extraRuns: number; // wide/no-ball penalty, byes, leg byes
  isLegal: boolean; // false for wides and no-balls: they don't count as one of the 6
  isWicket: boolean;
  wicketKind: string | null;
  commentary: string | null; // the AI line, filled in a moment after the ball
}

export interface MatchInfo {
  id: string;
  teamA: string;
  teamB: string;
  oversLimit: number;
}
