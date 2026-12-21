// Starts the whole app: the Next.js site and API, plus the ball simulator.
// (Day 3 adds the WebSocket to this same server.)
import "dotenv/config";
import { createServer } from "node:http";

const dev = !process.argv.includes("--prod");
// Must be set before Next.js is loaded
(process.env as Record<string, string>).NODE_ENV = dev ? "development" : "production";

async function main() {
  const { default: next } = await import("next");
  const { ensureDemoMatch, startSimulator } = await import("./src/server/simulator/runner");

  const port = parseInt(process.env.PORT || "3000", 10);
  const app = next({ dev });
  const handle = app.getRequestHandler();

  await app.prepare();
  await ensureDemoMatch();

  const server = createServer((req, res) => {
    handle(req, res);
  });
  server.listen(port, () => {
    console.log(`> Krikbuzz Live ready on http://localhost:${port} (${dev ? "development" : "production"})`);
  });

  startSimulator();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
