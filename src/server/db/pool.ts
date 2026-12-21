import { Pool } from "pg";
import { SCHEMA_SQL } from "./schema";

// Next.js reloads code often in development. Keeping the pool on `globalThis`
// stops us opening a new set of database connections on every reload.
const globalForPool = globalThis as unknown as { __pgPool?: Pool };

export function getPool(): Pool {
  if (!globalForPool.__pgPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) throw new Error("DATABASE_URL is not set");
    // Hosted databases (Railway public URLs) need SSL, the local one does not.
    const isLocal = /localhost|127\.0\.0\.1/.test(connectionString);
    globalForPool.__pgPool = new Pool({
      connectionString,
      ssl: isLocal ? false : { rejectUnauthorized: false },
      max: 10,
    });
  }
  return globalForPool.__pgPool;
}

export async function migrate(pool: Pool = getPool()): Promise<void> {
  await pool.query(SCHEMA_SQL);
}
