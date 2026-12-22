import { inningsFacts, templateRecap, type InningsFacts } from "@/lib/cricket/summary";
import { getPool } from "../db/pool";
import { toBall, type MatchRow } from "../matches/repo";
import { askLlm } from "./llm";

export interface InningsSummary extends InningsFacts {
  text: string;
  source: "ai" | "template"; // who wrote the paragraph
}

export type SummaryOutcome = { ok: true; summary: InningsSummary } | { ok: false; status: 404 | 409; error: string };

const SYSTEM =
  "You are a cricket writer. Write a recap of 2 or 3 short sentences from the facts below. " +
  "Use ONLY these facts. Do not add any number, name, record or detail that is not listed. No bullet points, no emojis.";

// Every number in the paragraph must already be in the facts. If the model sneaks in one of its own, we ignore its text.
export function numbersAreFromFacts(text: string, facts: string): boolean {
  const allowed = new Set(facts.match(/\d+(?:\.\d+)?/g) ?? []);
  return (text.match(/\d+(?:\.\d+)?/g) ?? []).every((n) => allowed.has(n));
}

const g = globalThis as unknown as { __krikbuzzSummaries?: Map<string, InningsSummary> };
const cache = () => (g.__krikbuzzSummaries ??= new Map());

async function ballsOfInnings(matchId: string, innings: number) {
  // this innings and the one before it (an even innings needs it for the target)
  const { rows } = await getPool().query("SELECT * FROM balls WHERE match_id = $1 AND innings IN ($2, $3) ORDER BY seq", [matchId, innings, innings - 1]);
  return rows.map(toBall);
}

async function latestInnings(matchId: string): Promise<number> {
  const { rows } = await getPool().query<{ n: number | null }>("SELECT MAX(innings) AS n FROM balls WHERE match_id = $1", [matchId]);
  return rows[0]?.n ?? 0;
}

// The summary of one finished innings. With no `innings`, the most recent finished one.
export async function summarizeInnings(match: MatchRow, innings?: number): Promise<SummaryOutcome> {
  const latest = await latestInnings(match.id);
  if (latest === 0) return { ok: false, status: 404, error: "No balls have been bowled yet, so there is nothing to summarise" };

  let target = innings;
  if (target === undefined) {
    // the latest innings if it is over, otherwise the one before it
    const facts = inningsFacts(match, latest, await ballsOfInnings(match.id, latest));
    target = facts.finished ? latest : latest - 1;
    if (target < 1) return { ok: false, status: 404, error: "No innings has finished yet" };
  }
  if (target > latest || target < 1) return { ok: false, status: 404, error: `Innings ${target} has not been played` };

  const key = `${match.id}:${target}`;
  const cached = cache().get(key);
  if (cached) return { ok: true, summary: cached };

  const facts = inningsFacts(match, target, await ballsOfInnings(match.id, target));
  if (!facts.finished) return { ok: false, status: 409, error: `Innings ${target} is still being played` };

  const template = templateRecap(facts);
  const ai = await askLlm({ system: SYSTEM, prompt: template, maxTokens: 140, timeoutMs: 4000 });
  const aiText = ai?.replace(/\s+/g, " ").trim();
  const useAi = !!aiText && aiText.length <= 600 && numbersAreFromFacts(aiText, template);

  const summary: InningsSummary = { ...facts, text: useAi ? aiText! : template, source: useAi ? "ai" : "template" };
  const store = cache();
  store.set(key, summary); // a finished innings never changes, so it is safe to keep
  if (store.size > 200) store.delete(store.keys().next().value!);
  return { ok: true, summary };
}
