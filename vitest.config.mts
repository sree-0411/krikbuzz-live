import { defineConfig } from "vitest/config";
import path from "node:path";

// Tests use their OWN database (krikbuzz_test) so they never touch your dev data.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  test: {
    globalSetup: ["./tests/global-setup.ts"],
    env: {
      DATABASE_URL: "postgres://krikbuzz:krikbuzz@localhost:5433/krikbuzz_test",
      NEXT_PUBLIC_GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com",
      JWT_SECRET: "test-secret-test-secret-test-secret-123456",
    },
    fileParallelism: false,
    testTimeout: 20000,
  },
});
