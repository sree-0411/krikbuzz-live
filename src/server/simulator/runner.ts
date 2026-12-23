import { getPool, migrate } from "../db/pool";
import { trimOldGames } from "../matches/repo";
import { bowlNextBall } from "./service";

const TICK_MS = 3000; // one ball every 3 seconds

const g = globalThis as unknown as { __simulatorTimer?: NodeJS.Timeout };

// Makes sure the tables and the always-live "demo" match exist.
export async function ensureDemoMatch(): Promise<void> {
  await migrate();
  await getPool().query(
    `INSERT INTO matches (id, team_a, team_b, status, looping)
     VALUES ('demo', 'India', 'Australia', 'live', true)
     ON CONFLICT (id) DO UPDATE SET looping = true, status = 'live'`,
  );
  // Clear out games older than the previous one (for a database that ran before trimming existed).
  const removed = await trimOldGames("demo");
  if (removed > 0) console.log(`[simulator] removed ${removed} balls from old demo games`);
}

// Starts the loop that keeps every looping live match moving, one ball per tick.
export function startSimulator(): void {
  if (g.__simulatorTimer) return; // never start two loops in one process

  let busy = false;
  g.__simulatorTimer = setInterval(async () => {
    if (busy) return; // the last tick is still running: skip rather than pile up
    busy = true;
    try {
      const { rows } = await getPool().query<{ id: string }>(
        "SELECT id FROM matches WHERE status = 'live' AND looping",
      );
      for (const { id } of rows) {
        const ball = await bowlNextBall(id);
        if (ball) console.log(`[simulator] ${id} ball #${ball.seq}`);
      }
    } catch (err) {
      console.error("[simulator] tick failed:", err);
    } finally {
      busy = false;
    }
  }, TICK_MS);
}

export function stopSimulator(): void {
  if (g.__simulatorTimer) clearInterval(g.__simulatorTimer);
  g.__simulatorTimer = undefined;
}
