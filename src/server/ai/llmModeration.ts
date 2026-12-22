import type { ModerationLayer } from "../chat/moderation";
import { askLlm } from "./llm";

// The last layer: a hosted language model gives a second opinion, but ONLY on messages the toxicity model
// found borderline. That keeps the number of calls tiny. If there is no key, the budget is used up or the
// model is slow, it says "no objection" and the earlier layers' decision stands.
const SYSTEM =
  "You moderate a friendly cricket fan chat. Reply with exactly one word. " +
  "Reply ABUSIVE if the message insults or attacks a person, uses slurs, harasses, threatens or spreads hate. " +
  "Reply OK for anything else, including strong opinions about the play such as 'bad shot' or 'terrible umpiring'.";

export const llmModerationLayer: ModerationLayer = {
  name: "llm",
  onlyIfUnsure: true,
  async check(text) {
    const answer = await askLlm({ system: SYSTEM, prompt: `Message: ${JSON.stringify(text)}`, maxTokens: 5, timeoutMs: 2500 });
    if (answer && /^\W*abusive\b/i.test(answer)) {
      return {
        allowed: false,
        layer: "llm",
        reason: "That message looks abusive, so it was not posted. Please keep the chat friendly.",
      };
    }
    return { allowed: true };
  },
};
