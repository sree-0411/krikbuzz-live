import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

// Loads public/sw.js in a sandbox with a fake browser around it, so we can test
// which requests it saves for offline use and how it answers when the network is gone.
type Handler = (event: unknown) => void;

function loadWorker(network: (url: string) => Promise<Response>) {
  const listeners: Record<string, Handler> = {};
  const stores = new Map<string, Map<string, Response>>();
  const keyOf = (req: Request | string) => (typeof req === "string" ? new URL(req, ORIGIN).href : req.url);
  const caches = {
    async open(name: string) {
      if (!stores.has(name)) stores.set(name, new Map());
      const store = stores.get(name)!;
      return {
        async put(req: Request | string, res: Response) {
          store.set(keyOf(req), res);
        },
        async addAll(urls: string[]) {
          for (const u of urls) store.set(keyOf(u), new Response(`precached ${u}`));
        },
      };
    },
    async match(req: Request | string, opts?: { cacheName?: string }) {
      const names = opts?.cacheName ? [opts.cacheName] : [...stores.keys()];
      for (const n of names) {
        const hit = stores.get(n)?.get(keyOf(req));
        if (hit) return hit.clone();
      }
      return undefined;
    },
    async keys() {
      return [...stores.keys()];
    },
    async delete(name: string) {
      return stores.delete(name);
    },
  };
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, fn: Handler) => (listeners[type] = fn),
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
  };
  const context: Record<string, unknown> = {
    self,
    caches,
    URL,
    Response,
    fetch: (req: Request | string) => network(typeof req === "string" ? req : req.url),
  };
  runInNewContext(readFileSync("public/sw.js", "utf8"), context);

  // Sends one request through the worker, the way a browser would.
  async function request(path: string, init: { mode?: string; headers?: Record<string, string>; method?: string } = {}) {
    const req = new Request(new URL(path, ORIGIN), { method: init.method ?? "GET", headers: init.headers });
    Object.defineProperty(req, "mode", { value: init.mode ?? "cors" });
    let answer: Promise<Response> | undefined;
    listeners.fetch({ request: req, respondWith: (p: Promise<Response>) => (answer = p) });
    return answer; // undefined: the worker left the request alone
  }
  async function install() {
    let done: Promise<unknown> = Promise.resolve();
    listeners.install({ waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  }

  // The page telling the worker what it loaded before the worker was switched on.
  async function tellLoaded(page: string, urls: string[]) {
    let done: Promise<unknown> = Promise.resolve();
    listeners.message({ data: { type: "save", page, urls }, waitUntil: (p: Promise<unknown>) => (done = p) });
    await done;
  }

  const strategyFor = context.strategyFor as (r: Record<string, unknown>) => string;
  return { request, install, tellLoaded, strategyFor, stores };
}

const ORIGIN = "https://krikbuzz.test";
const online = (url: string) => Promise.resolve(new Response(`fresh ${new URL(url).pathname}`));
const offline = () => Promise.reject(new TypeError("Failed to fetch"));

describe("offline helper: which requests it saves", () => {
  const { strategyFor } = loadWorker(online);
  const ask = (path: string, extra: Record<string, unknown> = {}) =>
    strategyFor({ method: "GET", url: ORIGIN + path, origin: ORIGIN, mode: "cors", hasAuth: false, isRsc: false, ...extra });

  it("keeps public match data for offline reading", () => {
    for (const p of ["/api/matches", "/api/matches/demo", "/api/matches/demo/leaderboard", "/api/matches/demo/summary", "/api/matches/demo/chat"]) {
      expect(ask(p), p).toBe("data");
    }
  });

  it("never saves the live catch-up, logins, or anything sent with a token", () => {
    // balls?since= must fail for real when offline, or the live connection would think it is fine
    expect(ask("/api/matches/demo/balls?since=10")).toBe("network");
    expect(ask("/api/auth/me")).toBe("network");
    expect(ask("/api/matches/demo/predictions", { hasAuth: true })).toBe("network");
    expect(ask("/api/matches/demo", { hasAuth: true })).toBe("network");
    expect(ask("/api/health")).toBe("network");
  });

  it("never touches POSTs, other websites, or the live line", () => {
    expect(ask("/api/matches/demo/chat", { method: "POST" })).toBe("network");
    expect(strategyFor({ method: "GET", url: "https://accounts.google.com/gsi/client", origin: ORIGIN, mode: "no-cors", hasAuth: false, isRsc: false })).toBe("network");
    expect(ask("/ws?matchId=demo&since=3")).toBe("network");
  });

  it("serves built JS and icons from the cache, and full page loads from the network first", () => {
    expect(ask("/_next/static/chunks/app.js")).toBe("static");
    expect(ask("/icons/icon-192.png")).toBe("static");
    expect(ask("/match/demo", { mode: "navigate" })).toBe("page");
    // Next.js's in-app page data (RSC) is left alone; when it fails offline, Next does a full page load
    expect(ask("/match/demo", { mode: "navigate", isRsc: true })).toBe("network");
    expect(ask("/match/demo")).toBe("network");
  });
});

describe("offline helper: answering without a network", () => {
  it("shows the last saved scorecard once the network is gone", async () => {
    let net = online;
    const w = loadWorker((u) => net(u));
    const first = await w.request("/api/matches/demo");
    expect(await first!.text()).toBe("fresh /api/matches/demo");

    net = offline;
    const later = await w.request("/api/matches/demo");
    expect(await later!.text()).toBe("fresh /api/matches/demo");
  });

  it("lets the live catch-up fail when offline instead of answering from a saved copy", async () => {
    let net = online;
    const w = loadWorker((u) => net(u));
    expect(await w.request("/api/matches/demo/balls?since=1")).toBeUndefined();
    net = offline;
    expect(await w.request("/api/matches/demo/balls?since=1")).toBeUndefined();
  });

  it("shows the offline page for a page that was never saved", async () => {
    const w = loadWorker(offline);
    await w.install();
    const res = await w.request("/admin", { mode: "navigate" });
    expect(await res!.text()).toBe("precached /offline");
  });

  it("shows a saved page instead of the offline page when it has one", async () => {
    let net = online;
    const w = loadWorker((u) => net(u));
    await w.install();
    await w.request("/match/demo", { mode: "navigate" });
    net = offline;
    const res = await w.request("/match/demo", { mode: "navigate" });
    expect(await res!.text()).toBe("fresh /match/demo");
  });

  it("fails as normal for match data it never saw", async () => {
    const w = loadWorker(offline);
    await expect(w.request("/api/matches/other")).rejects.toThrow("Failed to fetch");
  });

  it("does not save error answers", async () => {
    const w = loadWorker(() => Promise.resolve(new Response("boom", { status: 500 })));
    await w.request("/api/matches/demo");
    expect(w.stores.get("krikbuzz-data-v1")?.size ?? 0).toBe(0);
  });
});

describe("offline helper: saving what a first visit loaded", () => {
  it("saves the page, our scripts and the public match data, and nothing else", async () => {
    const w = loadWorker(online);
    await w.tellLoaded(`${ORIGIN}/match/demo`, [
      `${ORIGIN}/_next/static/chunks/app.js`,
      `${ORIGIN}/api/matches/demo`,
      `${ORIGIN}/api/matches/demo/balls?since=40`,
      `${ORIGIN}/api/auth/me`,
      `${ORIGIN}/api/matches/demo/predictions`,
      "https://accounts.google.com/gsi/client",
      "not a url",
    ]);
    const saved = (name: string) => [...(w.stores.get(name)?.keys() ?? [])].map((u) => new URL(u).pathname + new URL(u).search);
    expect(saved("krikbuzz-pages-v1")).toEqual(["/match/demo"]);
    expect(saved("krikbuzz-static-v1")).toEqual(["/_next/static/chunks/app.js"]);
    expect(saved("krikbuzz-data-v1")).toEqual(["/api/matches/demo"]);
  });

  it("then shows that saved scorecard offline", async () => {
    let net = online;
    const w = loadWorker((u) => net(u));
    await w.tellLoaded(`${ORIGIN}/match/demo`, [`${ORIGIN}/api/matches/demo`]);
    net = offline;
    expect(await (await w.request("/api/matches/demo"))!.text()).toBe("fresh /api/matches/demo");
    expect(await (await w.request("/match/demo", { mode: "navigate" }))!.text()).toBe("fresh /match/demo");
  });

  it("ignores messages that are not a save list", async () => {
    const w = loadWorker(online);
    await w.tellLoaded(`${ORIGIN}/match/demo`, "nope" as unknown as string[]);
    expect(w.stores.size).toBe(0);
  });
});
