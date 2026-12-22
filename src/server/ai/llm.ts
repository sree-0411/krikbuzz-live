import { createSlidingWindowLimiter, type RateLimiter } from "../chat/rateLimit";

// One small door to the hosted language models (Gemini first, Groq as the backup).
// Everything that uses an LLM goes through here, so the protections live in ONE place:
//   - nothing is configured -> it quietly answers "no" and callers use their built-in fallback
//   - a budget of calls per minute, so a free quota is not burned in the first hour
//   - a circuit breaker: after a 429 or an error a provider is skipped for a while
//   - a time limit on every call, so a slow model can never hold up the live feed
// Keys come from environment variables and are only ever sent to the provider itself.

export interface LlmRequest {
  system: string;
  prompt: string;
  maxTokens?: number;
  timeoutMs?: number;
}

interface Provider {
  name: "gemini" | "groq";
  key: string;
  call(req: Required<LlmRequest>, signal: AbortSignal): Promise<string | null>;
}

class ProviderError extends Error {
  constructor(public status: number, message: string, public retryAfterMs?: number) {
    super(message);
  }
}

const g = globalThis as unknown as {
  __krikbuzzLlm?: { blockedUntil: Map<string, number>; budget: RateLimiter; budgetPerMin: number; warned: Set<string> };
};

function state() {
  const perMin = Math.max(1, Number(process.env.LLM_MAX_PER_MIN) || 10);
  if (!g.__krikbuzzLlm || g.__krikbuzzLlm.budgetPerMin !== perMin) {
    g.__krikbuzzLlm = {
      blockedUntil: new Map(),
      budget: createSlidingWindowLimiter(perMin, 60_000),
      budgetPerMin: perMin,
      warned: new Set(),
    };
  }
  return g.__krikbuzzLlm;
}

// For tests: forget every breaker and budget.
export function resetLlmState(): void {
  g.__krikbuzzLlm = undefined;
}

function providers(): Provider[] {
  const list: Provider[] = [];
  const gemini = process.env.GEMINI_API_KEY?.trim();
  const groq = process.env.GROQ_API_KEY?.trim();

  if (gemini) {
    const model = process.env.GEMINI_MODEL?.trim() || "gemini-2.5-flash";
    list.push({
      name: "gemini",
      key: gemini,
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
              temperature: 0.7,
              // 2.5 models "think" first, which would eat a short answer's tokens
              ...(model.includes("2.5") ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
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
    const model = process.env.GROQ_MODEL?.trim() || "llama-3.1-8b-instant";
    list.push({
      name: "groq",
      key: groq,
      async call(req, signal) {
        const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          signal,
          headers: { "content-type": "application/json", authorization: `Bearer ${groq}` },
          body: JSON.stringify({
            model,
            max_tokens: req.maxTokens,
            temperature: 0.7,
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

  // LLM_PROVIDER=groq puts Groq first
  if (process.env.LLM_PROVIDER?.toLowerCase() === "groq") list.reverse();
  return list;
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
  const list = providers();
  if (list.length === 0) return null;

  const s = state();
  if (!(await s.budget.take("all")).ok) return null;

  const full: Required<LlmRequest> = { maxTokens: 80, timeoutMs: 3000, ...req };
  for (const p of list) {
    if ((s.blockedUntil.get(p.name) ?? 0) > Date.now()) continue;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), full.timeoutMs);
    try {
      const text = (await p.call(full, controller.signal))?.trim();
      if (text) return text;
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
  return null;
}
