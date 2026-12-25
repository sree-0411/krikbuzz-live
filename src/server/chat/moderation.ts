import { llmModerationLayer } from "../ai/llmModeration";
import { modelLayer } from "../ai/toxicity";

// Decides whether a chat message may be posted. It runs a list of "layers" in order and the first
// layer that objects wins: a word list, a small pre-trained toxicity model, and an optional
// language model that is only asked about borderline messages. Each smarter layer fails open
// (no model, too slow, no key), so the chat keeps working with whatever is available.
// `unsure` means "allowed, but only just": it wakes up layers marked onlyIfUnsure.
export type Verdict = { allowed: true; unsure?: boolean } | { allowed: false; layer: string; reason: string };

export interface ModerationLayer {
  name: string;
  onlyIfUnsure?: boolean; // run only when an earlier layer found the message borderline (saves calls to paid or limited services)
  check(text: string): Verdict | Promise<Verdict>;
}

const BLOCKED: Verdict = {
  allowed: false,
  layer: "word-list",
  reason: "That message looks abusive, so it was not posted. Please keep the chat friendly.",
};

// Strong abuse and slurs. A message is blocked if a word STARTS with one of these
// (so "fucking" and "shitty" are caught). Only long, unmistakable stems go here: a short stem
// would also catch innocent words (for example "nigg" would block "niggling injury").
const STEMS = [
  "fuck", "motherfuck", "shit", "bitch", "bastard", "cunt", "whore", "slut", "asshole", "dickhead",
  "retard", "nigger", "nigga", "faggot", "rape", "wanker", "twat",
  // Hindi / Hinglish abuse that fans use
  "madarchod", "madrchod", "behenchod", "bhenchod", "benchod", "bhosd", "chutiy", "gaand", "bsdk",
];

// Words that are only abuse when they are the WHOLE word ("ass" would match "assist" as a stem).
// ("lauda" is here, not above, because "laudable" starts with it.)
const EXACT = ["ass", "gandu", "randi", "harami", "lund", "lauda", "kys", "stfu", "dick", "piss"];

// Phrases that threaten someone. Matched after spaces are squeezed to one.
const PHRASES = ["kill yourself", "kill you", "kill u", "go die", "hope you die", "hope u die", "i will find you", "die in a fire"];

// Wishing harm on someone: a wish ("hope", "should", "god should make", "deserves to") followed within a
// few words by a harm ("die", "break his legs", "handicapped", "get injured"). The small toxicity model
// scores these as only "unsure", so without this rule they slipped through when no language model was set up.
// Not matched: "shouldnt"/"should not" (a negation is a different word or sits in between), "should have"
// (regret, as in "he should have killed the chase"), and "die hard".
const WISH = String.raw`(?:hope|hoping|hopes|wish|wishing|pray|praying|should|shud|must|may|let|deserves? to|needs? to|ought to|god (?:should|will|make|give|let))`;
const BODY = String.raw`(?:legs?|arms?|neck|bones|head|back|knees?|hands?|fingers?|skull|spine)`;
const WHOSE = String.raw`(?:his|her|their|your|ur|both)`;
const HARM = String.raw`(?:die(?! ?hard)|dies|be dead|was dead|were dead|drop dead|get killed|be killed|gets killed|killed|breaks? ${WHOSE} ${BODY}|cripple[ds]?|handicapped|paraly[sz]ed|disabled|cancer|aids|get (?:injured|hurt|run over)|gets (?:injured|hurt|run over)|be (?:injured|hurt|run over))`;
const WISHED_HARM = new RegExp(String.raw`\b${WISH}\b((?: [a-z]+){0,7}?) ${HARM}\b`, "g");
// ("doesn't" arrives as "doesn t", because the apostrophe is removed)
const NEGATION_OR_REGRET = new Set([
  "not", "never", "no", "nt", "t", "have", "isnt", "isn", "doesnt", "doesn", "dont", "don", "wont", "won", "didnt", "didn", "wasn", "aren",
]);
// someone for the harm to be aimed at ("the pitch should be dead" is about a pitch, not a person)
const PERSON = new Set([
  "he", "him", "his", "she", "her", "they", "them", "their", "someone", "somebody", "you", "u", "ur", "your", "yourself", "himself", "herself",
  "guy", "player", "batter", "batsman", "bowler", "captain", "keeper", "umpire", "fielder", "fan", "everyone",
]);

function wishesHarm(squeezed: string, tokens: string[]): boolean {
  if (!tokens.some((t) => PERSON.has(t))) return false;
  for (const m of squeezed.matchAll(WISHED_HARM)) {
    const between = m[1].trim().split(" ");
    if (!between.some((w) => NEGATION_OR_REGRET.has(w))) return true;
  }
  return false;
}

// Rude, but only abusive when pointed at someone ("you idiot"). "That was a stupid shot" is fine.
const INSULTS = new Set([
  "idiot", "idiots", "moron", "morons", "stupid", "dumb", "loser", "losers", "useless", "pathetic", "worthless",
  "trash", "garbage", "clown", "fool", "jerk", "scum", "coward", "shameless", "ugly", "disgrace",
]);
const SECOND_PERSON = new Set(["you", "u", "ur", "your", "youre", "yourself", "yo", "ya", "thou"]);

const LEET: Record<string, string> = { "0": "o", "1": "i", "3": "e", "4": "a", "5": "s", "7": "t", "@": "a", $: "s" };

// Lower-case, turn "sh1t" and "f@ck" into plain letters, and keep "*" (used as a mask: "f*ck").
// A "!" or "|" counts as the letter i only INSIDE a word ("sh!t"), never at the end ("ass!").
function normalize(text: string): string {
  const plain = text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/(?<=[a-z])[!|](?=[a-z])/g, "i");
  return [...plain].map((ch) => LEET[ch] ?? ch).join("");
}

function tokenize(normalized: string): string[] {
  const tokens = normalized.split(/[^a-z*]+/).filter(Boolean);
  // "f u c k": letters spaced apart are glued back into one word
  const out: string[] = [];
  let run = "";
  for (const t of [...tokens, ""]) {
    if (t.length === 1) {
      run += t;
      continue;
    }
    if (run.length >= 3) out.push(run); // the glued word ("fuck") ...
    if (run.length > 0) out.push(...run.split("")); // ... and the letters on their own ("u" still counts as "you")
    run = "";
    if (t) out.push(t);
  }
  return out;
}

const runsToOne = (t: string) => t.replace(/(.)\1+/g, "$1");
const runsToTwo = (t: string) => t.replace(/(.)\1{2,}/g, "$1$1");

// "fuuuck" -> "fuck", "assss" -> "ass". Returns every spelling worth checking.
function variants(token: string): string[] {
  return [...new Set([token, runsToTwo(token), runsToOne(token)])];
}

// "f*ck" matches "fuck" when each * stands for exactly one letter.
function maskedMatches(token: string, word: string): boolean {
  if (token.length !== word.length) return false;
  for (let i = 0; i < token.length; i++) if (token[i] !== "*" && token[i] !== word[i]) return false;
  return true;
}

function isBadToken(token: string): boolean {
  for (const v of variants(token)) {
    if (STEMS.some((s) => v.startsWith(s)) || EXACT.includes(v)) return true;
    if (v.includes("*") && [...STEMS, ...EXACT].some((w) => maskedMatches(v, w))) return true;
  }
  return false;
}

export const wordListLayer: ModerationLayer = {
  name: "word-list",
  check(text) {
    const normalized = normalize(text);
    const tokens = tokenize(normalized);

    if (tokens.some(isBadToken)) return BLOCKED;

    const squeezed = normalized.replace(/[^a-z]+/g, " ").trim();
    if (PHRASES.some((p) => squeezed.includes(p))) return BLOCKED;
    if (wishesHarm(` ${squeezed} `, tokens)) return BLOCKED;

    const aimedAtSomeone = tokens.some((t) => SECOND_PERSON.has(t));
    if (aimedAtSomeone && tokens.some((t) => variants(t).some((v) => INSULTS.has(v)))) return BLOCKED;

    return { allowed: true };
  },
};

// The layers, cheapest first: word list, then the toxicity model, then (only for borderline messages) a language model.
export const defaultLayers: ModerationLayer[] = [wordListLayer, modelLayer, llmModerationLayer];

export async function moderate(text: string, layers: ModerationLayer[] = defaultLayers): Promise<Verdict> {
  let unsure = false;
  for (const layer of layers) {
    if (layer.onlyIfUnsure && !unsure) continue;
    const verdict = await layer.check(text);
    if (!verdict.allowed) return verdict;
    if (verdict.unsure) unsure = true;
  }
  return { allowed: true };
}
