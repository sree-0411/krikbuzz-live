
// One small door to the hosted language models (Gemini first, Groq as the backup).
// Everything that uses an LLM goes through here, so the protections live in ONE place:
//   - nothing is configured -> it quietly answers "no" and callers use their built-in fallback
//   - each job has its own model: chat moderation uses one, writing (commentary, recaps, questions)
//     another. Free quotas are counted per model, so writing can never use up moderation's quota.
//   - a budget of calls per minute AND per day for each model, so a free quota is not burned early.
//     On a model that moderation uses, live moderation has first claim: other work may use at most
//     half of a minute's calls and 70% of a day's
//   - a circuit breaker: after a 429 or an error a provider is skipped for a while
//   - a time limit on every call, so a slow model can never hold up the live feed
// Keys come from environment variables and are only ever sent to the provider itself.

export interface LlmRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
  timeoutMs?: number;
  // "moderation" is a fan waiting on a chat message: first claim on the budget, Groq tried first (usually faster).
  // "background" is everything else.
  purpose?: "moderation" | "background";
  // Which model to use: chat moderation's ("moderation"), or the one for commentary, recaps and
  // questions ("writing"). Defaults to "moderation" for a moderation purpose, else "writing".
  task?: "moderation" | "writing";
  temperature?: number;
  json?: boolean; // ask the provider for a JSON reply
}

// Why there is no answer: no key at all, every provider out of budget or resting, or the call failed or timed out.
export type LlmResult = { ok: true; text: string; provider: string } | { ok: false; reason: "no-key" | "busy" | "failed" };

interface Provider {
  name: "gemini" | "groq";
  model: string;
  shared: boolean; // this model is also the provider's moderation model (live moderation keeps a reserve)
  key: string;
  perMin: number;
  perDay: number;
  call(req: Required<LlmRequest>, signal: AbortSignal): Promise<string | null>;
}

class ProviderError extends Error {
  constructor(public status: number, message: string, public retryAfterMs?: number) {
    super(message);
  }
}

// "At most `limit` calls in any `windowMs`", with a check that spends nothing, so a call refused by
// one allowance does not use up another. (Only this process counts: AI budgets are per server.)
class Allowance {
  private times: number[] = [];
  constructor(private limit: number, private windowMs: number) {}
  private prune(now: number) {
    while (this.times.length > 0 && this.times[0] <= now - this.windowMs) this.times.shift();
  }
  has(now = Date.now()): boolean {
    this.prune(now);
    return this.times.length < this.limit;
  }
  spend(now = Date.now()): void {
    this.times.push(now);
  }
}

interface Budget {
  perMin: number;
  perDay: number;
  all: Allowance; // every call to this model, per minute
  background: Allowance; // calls that are not live moderation: at most half a minute's budget
  day: Allowance; // every call to this model, per day
  dayBackground: Allowance; // not live moderation, on a model moderation also uses: at most 70% of the day
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const BACKGROUND_DAY_SHARE = 0.7;

const g = globalThis as unknown as {
  __krikbuzzLlm?: { blockedUntil: Map<string, number>; budgets: Map<string, Budget>; warned: Set<string> };
};

function state() {
  return (g.__krikbuzzLlm ??= { blockedUntil: new Map(), budgets: new Map(), warned: new Set() });
}

// Budgets are kept per model ("groq:openai/gpt-oss-20b"), because that is how the free quotas are counted.
function keyOf(p: Provider): string {
  return `${p.name}:${p.model}`;
}

function budgetFor(p: Provider): Budget {
  const s = state();
  let b = s.budgets.get(keyOf(p));
  if (!b || b.perMin !== p.perMin || b.perDay !== p.perDay) {
    b = {
      perMin: p.perMin,
      perDay: p.perDay,
      all: new Allowance(p.perMin, 60_000),
      background: new Allowance(Math.max(1, Math.floor(p.perMin / 2)), 60_000),
      day: new Allowance(p.perDay, DAY_MS),
      dayBackground: new Allowance(Math.max(1, Math.floor(p.perDay * BACKGROUND_DAY_SHARE)), DAY_MS),
    };
    s.budgets.set(keyOf(p), b);
  }
  return b;
}

// Calls per minute allowed for one model: GEMINI_MAX_PER_MIN / GROQ_MAX_PER_MIN, else LLM_MAX_PER_MIN, else 10.
function perMinute(name: string): number {
  const own = Number(process.env[`${name.toUpperCase()}_MAX_PER_MIN`]);
  return Math.max(1, own || Number(process.env.LLM_MAX_PER_MIN) || 10);
}

// Calls per day allowed for one model: GEMINI_MAX_PER_DAY / GROQ_MAX_PER_DAY, else LLM_MAX_PER_DAY.
// Defaults sit just under the free plans (Groq: about 100 requests a day per model).
// Counted by this server since it started, so a restart forgets the day's count.
const DEFAULT_PER_DAY = { gemini: 1000, groq: 95 } as const;
function perDay(name: "gemini" | "groq"): number {
  const own = Number(process.env[`${name.toUpperCase()}_MAX_PER_DAY`]);
  return Math.max(1, own || Number(process.env.LLM_MAX_PER_DAY) || DEFAULT_PER_DAY[name]);
}

// The model each provider uses for each job (all can be changed with settings, no code change).
export const DEFAULT_MODELS = {
  gemini: { moderation: "gemini-3.1-flash-lite", writing: "gemini-3.1-flash-lite" },
  groq: { moderation: "openai/gpt-oss-20b", writing: "qwen/qwen3.8-27b" },
} as const;

function modelsOf(name: "gemini" | "groq"): { moderation: string; writing: string } {
  const prefix = name.toUpperCase();
  const moderation = process.env[`${prefix}_MODEL`]?.trim() || DEFAULT_MODELS[name].moderation;
  // Gemini uses one model for both unless told otherwise; Groq gives writing a model (and so a quota) of its own.
  const writing =
    process.env[`${prefix}_COMMENTARY_MODEL`]?.trim() || (name === "gemini" ? moderation : DEFAULT_MODELS[name].writing);
  return { moderation, writing };
}

// For tests: forget every breaker and budget.
export function resetLlmState(): void {
  g.__krikbuzzLlm = undefined;
}

function providers(purpose: "moderation" | "background" = "background", task: "moderation" | "writing" = "writing"): Provider[] {
  const list: Provider[] = [];
  const gemini = process.env.GEMINI_API_KEY?.trim();
  const groq = process.env.GROQ_API_KEY?.trim();

  if (gemini) {
    const models = modelsOf("gemini");
    const model = models[task];
    list.push({
      name: "gemini",
      model,
      shared: model === models.moderation,
      key: gemini,
      perMin: perMinute("gemini"),
      perDay: perDay("gemini"),
      async call(req, signal) {
        const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
          method: "POST",
          signal,
          headers: { "content-type": "application/json", "x-goog-api-key": gemini }, // header, so the key never lands in a URL or a log
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: req.system }] },
            contents: [{ role: "user", parts: [{ text: req.prompt }] }],
            generationConfig: {
              maxOutputTokens: req.maxTokens,
              temperature: req.temperature,
              ...(req.json ? { responseMimeType: "application/json" } : {}),
              // Newer models "think" before answering, which costs seconds and eats a short answer's tokens.
              // 2.5 models can switch it off; 3.x models can only turn it down to "minimal" (about 0.5 s instead of 1-5 s).
              ...(model.includes("2.5")
                ? { thinkingConfig: { thinkingBudget: 0 } }
                : model.startsWith("gemini-3")
                  ? { thinkingConfig: { thinkingLevel: "minimal" } }
                  : {}),
            },
          }),
        });
        if (!res.ok) throw new ProviderError(res.status, `gemini ${res.status}`, retryAfter(res));
        const data = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
        return data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("") ?? null;
      },
    });
  }

  if (groq) {
    const models = modelsOf("groq");
    const model = models[task];
    const reasons = model.includes("gpt-oss");
    list.push({
      name: "groq",
      model,
      shared: model === models.moderation,
      key: groq,
      perMin: perMinute("groq"),
      perDay: perDay("groq"),
      async call(req, signal) {
        const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          signal,
          headers: { "content-type": "application/json", authorization: `Bearer ${groq}` },
          body: JSON.stringify({
            model,
            // gpt-oss models reason before answering: keep that short and give it room of its own,
            // or the reasoning uses up the reply and the answer comes back empty.
            ...(reasons ? { reasoning_effort: "low", include_reasoning: false } : {}),
            max_tokens: req.maxTokens + (reasons ? 200 : 0),
            temperature: req.temperature,
            ...(req.json ? { response_format: { type: "json_object" } } : {}),
            messages: [
              { role: "system", content: req.system },
              { role: "user", content: req.prompt },
            ],
          }),
        });
        if (!res.ok) throw new ProviderError(res.status, `groq ${res.status}`, retryAfter(res));
        const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
        return data.choices?.[0]?.message?.content ?? null;
      },
    });
  }

  // Moderation: Groq first (its small model usually answers fastest) unless MODERATION_PROVIDER=gemini.
  // Everything else: Gemini first unless LLM_PROVIDER=groq.
  const first =
    purpose === "moderation"
      ? (process.env.MODERATION_PROVIDER?.toLowerCase() ?? "groq")
      : (process.env.LLM_PROVIDER?.toLowerCase() ?? "gemini");
  return list.sort((a, b) => Number(b.name === first) - Number(a.name === first));
}

function retryAfter(res: Response): number | undefined {
  const seconds = Number(res.headers.get("retry-after"));
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : undefined;
}

export function llmConfigured(): boolean {
  return providers().length > 0;
}

// Asks the model. Returns the text, or null when there is no key, the budget is used up,
// every provider is cooling down, or the call failed or timed out. Never throws.
export async function askLlm(req: LlmRequest): Promise<string | null> {
  const r = await askLlmDetailed(req);
  return r.ok ? r.text : null;
}

// The same, but says WHY there is no answer (moderation reacts differently to "no key" and "out of budget").
export async function askLlmDetailed(req: LlmRequest): Promise<LlmResult> {
  const purpose = req.purpose ?? "background";
  const full: Required<LlmRequest> = {
    maxTokens: 80, timeoutMs: 3000, purpose, task: purpose === "moderation" ? "moderation" : "writing", temperature: 0.7, json: false, ...req,
  };
  const list = providers(full.purpose, full.task);
  if (list.length === 0) return { ok: false, reason: "no-key" };

  const s = state();
  let tried = false;
  for (const p of list) {
    if ((s.blockedUntil.get(keyOf(p)) ?? 0) > Date.now()) continue;
    const budget = budgetFor(p);
    const live = full.purpose === "moderation";
    // Check every allowance first, then spend: a refused call must not use up any of them.
    const needed = [budget.all, budget.day, ...(live ? [] : [budget.background]), ...(!live && p.shared ? [budget.dayBackground] : [])];
    if (!needed.every((a) => a.has())) continue;
    for (const a of needed) a.spend();
    tried = true;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), full.timeoutMs);
    try {
      const text = (await p.call(full, controller.signal))?.trim();
      if (text) return { ok: true, text, provider: p.name };
    } catch (err) {
      const status = err instanceof ProviderError ? err.status : 0;
      // 429: out of quota. 401/403: bad key. Anything else: a hiccup. Rest the provider a while.
      const rest = err instanceof ProviderError && err.retryAfterMs ? err.retryAfterMs : status === 429 ? 60_000 : status === 401 || status === 403 ? 600_000 : 15_000;
      s.blockedUntil.set(keyOf(p), Date.now() + rest); // per model: one model out of quota does not stop the other
      if ((status === 401 || status === 403) && !s.warned.has(p.name)) {
        s.warned.add(p.name);
        console.warn(`[llm] ${p.name} rejected the API key (${status}). Check ${p.name.toUpperCase()}_API_KEY.`);
      }
    } finally {
      clearTimeout(timer);
    }
  }
  return { ok: false, reason: tried ? "failed" : "busy" };
}
