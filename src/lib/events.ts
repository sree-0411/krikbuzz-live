// The extra messages that travel over the live line besides balls.
// Balls are `{ type: "ball", seq, ... }`. Everything here has a different `type`
// and carries no `seq`, so a client that only wants balls can ignore them.

export interface ChatMessage {
  id: number;
  matchId: string;
  userId: string;
  name: string;
  text: string;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  scored: number; // predictions that have been scored already
  predictions: number; // all predictions made in this match
}

export type ChatEvent = { type: "chat" } & ChatMessage;
export type LeaderboardEvent = { type: "leaderboard"; matchId: string; leaderboard: LeaderboardEntry[] };
export type LiveEvent = ChatEvent | LeaderboardEvent;
