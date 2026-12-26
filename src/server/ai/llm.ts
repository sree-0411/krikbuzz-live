import { createSlidingWindowLimiter, type RateLimiter } from "../chat/rateLimit";

// One small door to the hosted language models (Gemini first, Groq as the backup).
// Everything that uses an LLM goes through here, so the protections live in ONE place:
//   - nothing is configured -> it quietly answers "no" and callers use their built-in fallback
//   - a budget of calls per minute for EACH provider, so a free quota is not burned in the first hour.
//     Chat moderation has first claim on it: everything else (commentary, summaries, questions) may use
//     at most half, so a busy over of commentary can never leave moderation without calls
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
  temperature?: number;
  json?: boolean; // ask the provider for a JSON reply
}

// Why there is no answer: no key at all, every provider out of budget or resting, or the call failed or timed out.
export type LlmResult = { ok: true; text: string; provider: string } | { ok: false; reason: "no-key" | "busy" | "failed" };

interface Provider {
  name: "gemini" | "groq";
  key: string;
  perMin: number;
  call(req: Required<LlmRequest>, signal: AbortSignal): Promise<string | null>;
}

class ProviderError extends Error {
  constructor(public status: number, message: string, public retryAfterMs?: number) {
    super(message);
  }
}

interface Budget {
  perMin: number;
  all: RateLimiter; // every call to this provider
  background: RateLimiter; // calls that are not moderation: at most half of the provider's budget
}

const g = globalThis as unknown as {
  __krikbuzzLlm?: { blockedUntil: Map<string, number>; budgets: Map<string, Budget>; warned: Set<string> };
};

function state() {
  return (g.__krikbuzzLlm ??= { blockedUntil: new Map(), budgets: new Map(), warned: new Set() });
}

function budgetFor(p: Provider): Budget {
  const s = state();
  let b = s.budgets.get(p.name);
  if (!b || b.perMin !== p.perMin) {
    b = {
      perMin: p.perMin,
      all: createSlidingWindowLimiter(p.perMin, 60_000),
      background: createSlidingWindowLimiter(Math.max(1, Math.floor(p.perMin / 2)), 60_000),
    };
    s.budgets.set(p.name, b);
  }
  return b;
}

// Calls per minute allowed for one provider: GEMINI_MAX_PER_MIN / GROQ_MAX_PER_MIN, else LLM_MAX_PER_MIN, else 10.
function perMinute(name: string): number {
  const own = Number(process.env[`${name.toUpperCase()}_MAX_PER_MIN`]);
  return Math.max(1, own || Number(process.env.LLM_MAX_PER_MIN) || 10);
}

// For tests: forget every breaker and budget.
export function resetLlmState(): void {
  g.__krikbuzzLlm = undefined;
}

function providers(purpose: "moderation" | "background" = "background"): Provider[] {
  const list: Provider[] = [];
  const gemini = process.env.GEMINI_API_KEY?.trim();
  const groq = process.env.GROQ_API_KEY?.trim();

  if (gemini) {
    const model = process.env.GEMINI_MODEL?.trim() || "gemini-3.1-flash-lite";
    list.push({
      name: "gemini",
      key: gemini,
      perMin: perMinute("gemini"),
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
    const model = process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b";
    const reasons = model.includes("gpt-oss");
    list.push({
      name: "groq",
      key: groq,
      perMin: perMinute("groq"),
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
  const full: Required<LlmRequest> = { maxTokens: 80, timeoutMs: 3000, purpose: "background", temperature: 0.7, json: false, ...req };
  const list = providers(full.purpose);
  if (list.length === 0) return { ok: false, reason: "no-key" };

  const s = state();
  let tried = false;
  for (const p of list) {
    if ((s.blockedUntil.get(p.name) ?? 0) > Date.now()) continue;
    const budget = budgetFor(p);
    if (full.purpose !== "moderation" && !(await budget.background.take("calls")).ok) continue;
    if (!(await budget.all.take("calls")).ok) continue;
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
      s.blockedUntil.set(p.name, Date.now() + rest);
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
