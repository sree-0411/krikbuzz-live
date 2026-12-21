import { Pool } from "pg";
import { migrate } from "../src/server/db/pool";

const ADMIN_URL = "postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz";
const TEST_URL = "postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz_test";

// Runs once before all tests: creates the test database and its tables.
export default async function setup() {
  const admin = new Pool({ connectionString: ADMIN_URL });
  const { rowCount } = await admin.query("SELECT 1 FROM pg_database WHERE datname = 'krikbuzz_test'");
  if (!rowCount) await admin.query("CREATE DATABASE krikbuzz_test");
  await admin.end();

  const test = new Pool({ connectionString: TEST_URL });
  await migrate(test);
  await test.end();
}
