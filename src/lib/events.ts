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
// The AI's nicer line for a ball that already went out with its built-in line.
export type CommentaryEvent = { type: "commentary"; matchId: string; seq: number; commentary: string };
// A chat message that was removed after it was posted (a background check found it abusive).
export type ChatDeletedEvent = { type: "chat_deleted"; matchId: string; id: number };
// How many fans have the match open. Sent only to connections that ask for it (`&presence=1`),
// so a client that expects nothing but balls never sees it.
export type PresenceEvent = { type: "presence"; matchId: string; watchers: number };
export type LiveEvent = ChatEvent | LeaderboardEvent | CommentaryEvent | ChatDeletedEvent | PresenceEvent;
