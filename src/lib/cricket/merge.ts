// Adds newly received balls to the ones a phone already has.
// - a ball that arrives twice (live AND in a catch-up) is kept once, the newer copy wins
// - the result is always in order of seq
// - only the latest innings and the one before it are kept, which is all the scoreboard needs
export function mergeBalls<T extends { seq: number; innings: number }>(existing: T[], incoming: T[]): T[] {
  const bySeq = new Map<number, T>();
  for (const b of existing) bySeq.set(b.seq, b);
  for (const b of incoming) bySeq.set(b.seq, b);

  const all = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  if (all.length === 0) return all;
  const latest = all[all.length - 1].innings;
  return all.filter((b) => b.innings >= latest - 1);
}
