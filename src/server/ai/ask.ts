import { ballLabel, computeScoreboard } from "@/lib/cricket/scoreboard";
import { batterStats, boundaryCount, bowlerStats, extrasBreakdown, lastCompletedOver, lastWicket, overSummary } from "@/lib/cricket/stats";
import type { Ball } from "@/lib/cricket/types";
import { recentBalls, type MatchRow } from "../matches/repo";
import { askLlm } from "./llm";

// "Ask the match". The rule that makes it trustworthy:
//   the ANSWER is always built from numbers worked out from the stored balls, never written by an AI.
// Step 1: work out which kind of question it is (keyword rules; if those fail, an AI may pick from the fixed list below).
// Step 2: work out the facts for that question type from the database.
// Step 3: put the facts into a sentence.
// A question that is none of the known kinds gets an honest "I don't have that".

export const INTENTS = [
  "score", "top_scorer", "top_bowler", "wickets", "run_rate", "last_over", "over_runs",
  "boundaries", "extras", "last_ball", "target", "last_wicket", "player",
] as const;
export type Intent = (typeof INTENTS)[number];

export interface Detected {
  intent: Intent;
  scope: "innings" | "game";
  player?: string; // a full name exactly as it appears in the match data
  candidates?: string[]; // several players matched the name: ask which one
  over?: number; // 0-based, like the balls
}

export interface AskResult {
  answer: string;
  intent: Intent | null;
  answered: boolean;
}

const CAN_ANSWER =
  "I can answer questions about the score, the top scorer, wickets, the run rate, the last over, boundaries, " +
  "extras, the target, the last wicket or a particular player's runs and wickets.";

export const UNKNOWN_ANSWER = `I can't answer that. I don't have that in this match's data. ${CAN_ANSWER}`;
export const UNKNOWN_PLAYER_ANSWER = `I can't answer that. That name is not a player or team in this match, and I don't have it in the match's data. ${CAN_ANSWER}`;

// ---------- step 1: which kind of question? ----------

const FUTURE = /\b(will|going to|gonna|predict|prediction|tomorrow|next match|forecast|odds|chances?|who wins|winner)\b/;

function words(s: string): string[] {
  return s.toLowerCase().replace(/[^a-z0-9\s'-]/g, " ").split(/\s+/).filter(Boolean);
}

// Which known players does the question mention? A first name or a last name is enough.
export function findPlayers(question: string, players: string[]): string[] {
  const q = words(question);
  const text = ` ${q.join(" ")} `;
  const exact = players.filter((p) => text.includes(` ${p.toLowerCase()} `));
  if (exact.length > 0) return exact;
  return players.filter((p) => p.toLowerCase().split(" ").some((part) => part.length >= 3 && q.includes(part)));
}

// Words that may be capitalised or used as a subject without being somebody's name.
const COMMON = new Set(
  ("a an and any are as at be been both by can could current did do does for from get give got had has have how i if in innings is it its " +
    "last latest list many match me more most my no not now of on one or our out over overs please previous recent say show so some " +
    "tell that the their them there these they this to total tonight today up us was we were what whats when where which who whos whom " +
    "whose why will with would you your ball balls batter batters batsman batsmen batting bowler bowlers bowling boundaries boundary bye byes " +
    "chase extra extras four fours game innings leg legbye legbyes no-ball noball noballs opener openers rate required run runs score scored " +
    "scorer scores side six sixes target team top highest best wicket wickets wide wides rpo t20 test odi").split(" "),
);
const SUBJECT_OK = new Set(
  ("they he she it we you i who anyone anybody someone somebody everyone everybody team side both either each all " +
    "batter batters batsman batsmen bowler bowlers opener openers innings match game").split(" "),
);
const SUBJECT_RE =
  /\b(?:did|does|do|has|have|is|was|were|will)\s+(?:the\s+)?([a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)?)\s+(?:score|scored|make|made|take|took|taken|bowl|bowled|bat|batted|batting|hit|get|got|dismiss|dismissed|concede|conceded|play|played)\b/;

// Is the question about somebody who is not in this match? ("How many runs did Virat Kohli score?")
// Such a question must be refused, NOT answered with the team's score as if it were the same thing.
export function mentionsUnknownPerson(question: string, players: string[], teams: string[]): boolean {
  const known = new Set<string>();
  for (const name of [...players, ...teams]) for (const part of name.toLowerCase().split(/\s+/)) known.add(part);

  // "did <somebody> score ...": is that somebody someone we know?
  const m = SUBJECT_RE.exec(question.toLowerCase());
  if (m) {
    const subject = m[1].split(/\s+/).filter((w) => w !== "the");
    if (subject.length > 0 && !subject.some((w) => known.has(w) || SUBJECT_OK.has(w) || COMMON.has(w))) return true;
  }

  // a name written with a capital letter that is neither a player nor a team nor an ordinary word
  const tokens = question.match(/[A-Za-z][A-Za-z'\u2019-]*/g) ?? [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (!/^[A-Z]/.test(t) || (i === 0 && tokens.length > 3)) continue; // a capital at the start of a sentence means nothing
    const w = t.toLowerCase().replace(/['\u2019]s$/, "");
    if (!known.has(w) && !COMMON.has(w)) return true;
  }
  return false;
}

export function detectIntent(question: string, players: string[]): Detected | null {
  const q = question.toLowerCase();
  if (FUTURE.test(q)) return null; // we only know what has happened
  const scope: Detected["scope"] = /\b(match|game|overall|both innings|whole)\b/.test(q) ? "game" : "innings";
  const done = (d: Omit<Detected, "scope">): Detected => ({ scope, ...d });

  const named = findPlayers(question, players);
  if (named.length === 1) return done({ intent: "player", player: named[0] });
  if (named.length > 1) return done({ intent: "player", candidates: named }); // ambiguous: we ask which one they mean

  const over = /\bover\s*(?:number\s*)?(\d{1,2})\b|\b(\d{1,2})(?:st|nd|rd|th)\s+over\b/.exec(q);
  if (over && /\b(runs?|score|scored|went|conceded|cost)\b/.test(q)) {
    return done({ intent: "over_runs", over: Number(over[1] ?? over[2]) - 1 });
  }

  if (/\blast wicket\b|\blatest wicket\b|\bwho (?:got|was|is) out\b|\bfall of wicket|\bwho (?:just )?got (?:out|dismissed)/.test(q)) return done({ intent: "last_wicket" });
  if (/\b(most|top|best|leading|highest)\b.*\bwickets?\b|\bbest bowler\b|\btop bowler\b|\bwho (?:has )?(?:took|taken|got)\b.*\bwickets?\b|\bleading bowler\b/.test(q)) return done({ intent: "top_bowler" });
  if (/\b(top|highest|leading|best|most)\b.*\b(scor\w*|runs?|bat\w*)\b|\bwho (?:has )?scored (?:the )?most\b|\btop scorer\b|\bbest bat\w*/.test(q)) return done({ intent: "top_scorer" });
  if (/\blast over\b|\bprevious over\b|\blatest over\b|\brecent over\b/.test(q)) return done({ intent: "last_over" });
  if (/\blast ball\b|\blatest ball\b|\bprevious ball\b|\bwhat just happened\b/.test(q)) return done({ intent: "last_ball" });
  if (/\bwickets?\b|\bdown\b|\bdismissals?\b/.test(q)) return done({ intent: "wickets" });
  if (/\bboundar\w*|\bfours?\b|\bsix(?:es)?\b|\bmaximums?\b|\bmaxes\b/.test(q)) return done({ intent: "boundaries" });
  if (/\bextras?\b|\bwides?\b|\bno[- ]?balls?\b|\bbyes?\b|\bleg[- ]?byes?\b/.test(q)) return done({ intent: "extras" });
  if (/\brun[- ]?rate\b|\brpo\b|\brequired rate\b|\bscoring rate\b/.test(q)) return done({ intent: "run_rate" });
  if (/\btarget\b|\bneed(?:s|ed)?\b|\brequire[ds]?\b|\bto win\b|\bchase\b/.test(q)) return done({ intent: "target" });
  if (/\bscore\b|\bruns\b|\btotal\b|\bhow many\b|\bstatus\b|\bwhere are we\b|\bso far\b/.test(q)) return done({ intent: "score" });
  return null;
}

// An AI may help ONLY to choose the kind of question when the rules could not. What it says is checked against the
// fixed list and the real player names, so it cannot make the answer say anything the data does not contain.
async function classifyWithLlm(question: string, players: string[], oversLimit: number): Promise<Detected | null> {
  const reply = await askLlm({
    system:
      "You sort cricket questions into categories. Reply with JSON only, no other text, like " +
      '{"intent":"top_scorer","player":null,"over":null,"scope":"innings"}. ' +
      `intent must be one of: ${INTENTS.join(", ")}, or "none" if the question is not about this match's data ` +
      "(for example predictions, who will win, opinions about players, other matches). " +
      'Casual questions about how a side is doing ("how are the boys doing", "are they in trouble", "is the chase on") are "score" ' +
      '(or "target" when they are about a chase). Slang: "maximums" are sixes; "who has been smashing it" asks for the top scorer. ' +
      '"player" is a name from the list when the question is about one player, otherwise null. ' +
      '"over" is the over number (1 or more) when the question names one, otherwise null. ' +
      '"scope" is "game" if the question is about the whole match, otherwise "innings".',
    prompt: `Players: ${players.join(", ") || "(none yet)"}\nQuestion: ${JSON.stringify(question)}`,
    maxTokens: 60,
    timeoutMs: 3000,
    temperature: 0,
    json: true,
  });
  const json = reply?.match(/\{[\s\S]*\}/)?.[0];
  if (!json) return null;
  try {
    const p = JSON.parse(json) as { intent?: unknown; player?: unknown; over?: unknown; scope?: unknown };
    if (typeof p.intent !== "string" || !(INTENTS as readonly string[]).includes(p.intent)) return null;
    const player = typeof p.player === "string" ? players.find((n) => n.toLowerCase() === p.player!.toString().toLowerCase()) : undefined;
    const over = typeof p.over === "number" && Number.isInteger(p.over) && p.over >= 1 && p.over <= oversLimit ? p.over - 1 : undefined;
    const intent = p.intent as Intent;
    if (intent === "player" && !player) return null;
    if (intent === "over_runs" && over === undefined) return null;
    return { intent, scope: p.scope === "game" ? "game" : "innings", player, over };
  } catch {
    return null;
  }
}

// ---------- step 2 and 3: the facts, then the sentence ----------

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const sequence = (balls: Ball[]) => balls.map((b) => ballLabel(b)).join(" ");

function kindPhrase(b: Ball): string {
  switch (b.wicketKind) {
    case "bowled": return `bowled by ${b.bowler}`;
    case "caught": return `caught off ${b.bowler}`;
    case "lbw": return `lbw to ${b.bowler}`;
    case "stumped": return `stumped off ${b.bowler}`;
    case "run out": return "run out";
    default: return `out (${b.wicketKind ?? "dismissed"})`;
  }
}

export function answerFrom(d: Detected, match: MatchRow, balls: Ball[], players: string[]): string {
  if (balls.length === 0) return "No balls have been bowled yet, so there is nothing to report.";

  const sb = computeScoreboard(match, balls);
  const inningsBalls = balls.filter((b) => b.innings === sb.innings);
  const pair = Math.ceil(sb.innings / 2);
  const gameBalls = balls.filter((b) => Math.ceil(b.innings / 2) === pair);
  const scoped = d.scope === "game" ? gameBalls : inningsBalls;
  const where = d.scope === "game" ? "in this game" : "in this innings";
  const team = sb.battingTeam;

  switch (d.intent) {
    case "score": {
      let text = `${team} are ${sb.runs}/${sb.wickets} after ${sb.overs} overs (run rate ${sb.runRate.toFixed(2)}).`;
      if (sb.target !== null) {
        text += sb.runsNeeded === 0 ? " They have reached the target." : ` They need ${sb.runsNeeded} more from ${plural(sb.ballsRemaining, "ball")} to win (target ${sb.target}).`;
      }
      if (sb.finished) text += " The innings is over.";
      if (sb.previous) text += ` ${sb.previous.team} made ${sb.previous.runs}/${sb.previous.wickets} in ${sb.previous.overs} overs.`;
      return text;
    }

    case "top_scorer": {
      const lines = batterStats(scoped);
      const best = lines[0];
      if (!best || best.runs === 0) return `Nobody has scored off the bat yet ${where}.`;
      const tied = lines.filter((l) => l.runs === best.runs);
      if (tied.length > 1) return `${tied.map((l) => l.name).join(" and ")} are level at the top ${where} with ${plural(best.runs, "run")} each.`;
      return `${best.name} is the top scorer ${where} with ${plural(best.runs, "run")} off ${plural(best.balls, "ball")} (${plural(best.fours, "four")}, ${plural(best.sixes, "six", "sixes")}).`;
    }

    case "top_bowler": {
      const best = bowlerStats(scoped)[0];
      if (!best || best.wickets === 0) return `No bowler has taken a wicket yet ${where}.`;
      return `${best.name} leads the bowlers ${where} with ${plural(best.wickets, "wicket")} for ${plural(best.runs, "run")} in ${best.overs} overs.`;
    }

    case "wickets": {
      const n = scoped.filter((b) => b.isWicket).length;
      return d.scope === "game"
        ? `${plural(n, "wicket")} ${n === 1 ? "has" : "have"} fallen in this game.`
        : `${plural(n, "wicket")} ${n === 1 ? "has" : "have"} fallen in this innings (${team} are ${sb.runs}/${sb.wickets}).`;
    }

    case "run_rate": {
      let text = `${team}'s run rate is ${sb.runRate.toFixed(2)} (${plural(sb.runs, "run")} from ${sb.overs} overs).`;
      if (sb.requiredRate !== null && sb.runsNeeded !== 0) text += ` The required rate is ${sb.requiredRate.toFixed(2)}.`;
      return text;
    }

    case "last_over": {
      const o = lastCompletedOver(inningsBalls, sb.innings);
      if (o === null) return "No over has been completed yet in this innings.";
      const s = overSummary(inningsBalls, sb.innings, o);
      return `Over ${o + 1} was the last completed over: ${sequence(s.balls)}, ${plural(s.runs, "run")} in total.`;
    }

    case "over_runs": {
      const o = d.over ?? 0;
      const s = overSummary(inningsBalls, sb.innings, o);
      if (s.balls.length === 0) return `Over ${o + 1} has not been bowled yet in this innings.`;
      return s.complete
        ? `Over ${o + 1} went for ${plural(s.runs, "run")} (${sequence(s.balls)}).`
        : `Over ${o + 1} is in progress: ${plural(s.runs, "run")} from ${plural(s.legal, "legal ball")} so far (${sequence(s.balls)}).`;
    }

    case "boundaries": {
      const c = boundaryCount(scoped);
      return d.scope === "game"
        ? `There have been ${plural(c.fours, "four")} and ${plural(c.sixes, "six", "sixes")} in this game.`
        : `${team} have hit ${plural(c.fours, "four")} and ${plural(c.sixes, "six", "sixes")} in this innings.`;
    }

    case "extras": {
      const e = extrasBreakdown(scoped);
      if (e.total === 0) return `There have been no extras ${where}.`;
      return `There have been ${plural(e.total, "extra")} ${where}: ${plural(e.wides, "wide")}, ${plural(e.noballs, "no-ball")}, ${plural(e.byes, "bye")} and ${plural(e.legbyes, "leg bye")}.`;
    }

    case "last_ball": {
      const b = inningsBalls.at(-1)!;
      const what = b.isWicket
        ? `OUT, ${kindPhrase(b)}`
        : b.extraType
          ? `${b.extraType === "noball" ? "no-ball" : b.extraType === "legbye" ? "leg bye" : b.extraType}${b.runs > 0 ? ` and ${plural(b.runs, "run")} off the bat` : ""}`
          : b.runs === 0
            ? "no run"
            : plural(b.runs, "run");
      return `The last ball, in over ${b.over + 1}: ${b.bowler} to ${b.batsman}, ${what}.`;
    }

    case "target": {
      if (sb.target === null) return `There is no target yet, because ${team} are batting first.`;
      if (sb.runsNeeded === 0) return `${team} have reached the target of ${sb.target}.`;
      return `${team} need ${plural(sb.runsNeeded ?? 0, "more run")} from ${plural(sb.ballsRemaining, "ball")} (target ${sb.target}).`;
    }

    case "last_wicket": {
      const w = lastWicket(scoped);
      if (!w) return `No wickets have fallen yet ${where}.`;
      return `The last wicket: ${w.batsman}, ${kindPhrase(w)}, in over ${w.over + 1}.`;
    }

    case "player": {
      if (!d.player) return `Which player do you mean: ${(d.candidates ?? players).join(" or ")}?`;
      let sample = scoped;
      let label = where;
      let intro = "";
      // He may have played in the other innings of this game: look there before saying he has not played.
      if (d.scope === "innings" && !sample.some((b) => b.batsman === d.player || b.bowler === d.player)) {
        sample = gameBalls;
        label = "in this game";
        if (sample.some((b) => b.batsman === d.player || b.bowler === d.player)) intro = `${d.player} has not batted or bowled in this innings. `;
      }
      const bat = batterStats(sample).find((l) => l.name === d.player);
      const bowl = bowlerStats(sample).find((l) => l.name === d.player);
      const parts: string[] = [];
      if (bat) parts.push(`${bat.name} has ${plural(bat.runs, "run")} off ${plural(bat.balls, "ball")} (${plural(bat.fours, "four")}, ${plural(bat.sixes, "six", "sixes")})${bat.out ? `, out ${bat.wicketKind ?? ""}`.trimEnd() : ", not out"} ${label}.`);
      if (bowl) parts.push(`${bowl.name} has bowled ${bowl.overs} overs ${label}: ${plural(bowl.wickets, "wicket")} for ${plural(bowl.runs, "run")}.`);
      return parts.length > 0 ? intro + parts.join(" ") : `${d.player} has not batted or bowled ${where}.`;
    }
  }
}

// The whole thing: question in, honest answer out.
export async function askTheMatch(match: MatchRow, question: string): Promise<AskResult> {
  const balls = await recentBalls(match.id);
  const players = [...new Set(balls.flatMap((b) => [b.batsman, b.bowler]))];

  if (mentionsUnknownPerson(question, players, [match.teamA, match.teamB])) {
    return { answer: UNKNOWN_PLAYER_ANSWER, intent: null, answered: false };
  }

  let detected = detectIntent(question, players);
  const asksForFuture = FUTURE.test(question.toLowerCase());
  if (!detected && !asksForFuture) detected = await classifyWithLlm(question, players, match.oversLimit);
  if (!detected) return { answer: UNKNOWN_ANSWER, intent: null, answered: false };

  return { answer: answerFrom(detected, match, balls, players), intent: detected.intent, answered: true };
}
