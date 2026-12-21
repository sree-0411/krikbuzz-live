import "dotenv/config";
import { getPool, migrate } from "../src/server/db/pool";
import { hashPassword } from "../src/server/auth/password";

// Creates the always-live "demo" match and the first admin account.
// Safe to run again: it never duplicates anything.
async function main() {
  const pool = getPool();
  await migrate(pool);

  await pool.query(
    `INSERT INTO matches (id, team_a, team_b, status, looping)
     VALUES ('demo', 'India', 'Australia', 'live', true)
     ON CONFLICT (id) DO UPDATE SET looping = true`,
  );

  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  const name = process.env.ADMIN_NAME?.trim() || "Admin";
  if (!email || !password || password.length < 8) {
    throw new Error("Set ADMIN_EMAIL and ADMIN_PASSWORD (8+ characters) in .env");
  }

  const hash = await hashPassword(password);
  // If the account already exists we make sure it is an admin, but keep its password.
  await pool.query(
    `INSERT INTO users (name, email, password_hash, role)
     VALUES ($1, $2, $3, 'admin')
     ON CONFLICT ((lower(email))) DO UPDATE SET role = 'admin'`,
    [name, email, hash],
  );

  console.log(`Seeded demo match and admin account (${email}).`);
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
