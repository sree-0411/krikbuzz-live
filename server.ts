// Starts the whole app: the Next.js site and API, plus the ball simulator.
// The WebSocket for live scores (/ws) lives on this same server.
import "dotenv/config";
import { createServer } from "node:http";

const dev = !process.argv.includes("--prod");
// Must be set before Next.js is loaded
(process.env as Record<string, string>).NODE_ENV = dev ? "development" : "production";

async function main() {
  const { default: next } = await import("next");
  const { ensureDemoMatch, startSimulator } = await import("./src/server/simulator/runner");
  const { attachWebSocket } = await import("./src/server/realtime/hub");

  const port = parseInt(process.env.PORT || "3000", 10);
  const server = createServer((req, res) => {
    handle(req, res);
  });
  const app = next({ dev, httpServer: server });
  const handle = app.getRequestHandler();

  await app.prepare();
  await ensureDemoMatch();

  // Live scores at /ws. Anything else (Next.js's own dev-mode connection) goes back to Next.js.
  attachWebSocket(server, app.getUpgradeHandler());

  server.listen(port, () => {
    console.log(`> Krikbuzz Live ready on http://localhost:${port} (${dev ? "development" : "production"})`);
  });

  startSimulator();

  // The toxicity model loads in the background. Until it is ready, chat moderation uses the word list alone.
  const { startToxicityModel } = await import("./src/server/ai/toxicityRuntime");
  void startToxicityModel();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
