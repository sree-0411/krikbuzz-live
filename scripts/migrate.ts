import "dotenv/config";
import { getPool, migrate } from "../src/server/db/pool";

async function main() {
  await migrate();
  console.log("Database tables are ready.");
  await getPool().end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
