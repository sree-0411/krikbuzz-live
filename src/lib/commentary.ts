import type { Ball } from "./cricket/types";

// The built-in commentary line. It is written from the ball's own row and nothing else, so it can
// never state a score or a fact the ball does not contain. It is available the instant a ball is
// saved, which is why the live feed never has to wait for an AI.
type Facts = Pick<Ball, "innings" | "over" | "ballInOver" | "batsman" | "bowler" | "runs" | "extraType" | "extraRuns" | "isWicket" | "wicketKind">;

// The same ball always gets the same line, but different balls get different wording.
function pick<T>(options: T[], b: Facts): T {
  const key = `${b.innings}.${b.over}.${b.ballInOver}.${b.batsman}.${b.runs}.${b.extraType ?? ""}.${b.isWicket}`;
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return options[h % options.length];
}

export function templateCommentary(b: Facts): string {
  const { batsman: bat, bowler: bowl } = b;

  if (b.isWicket) {
    switch (b.wicketKind) {
      case "bowled":
        return pick([`OUT! ${bowl} cleans up ${bat}, bowled!`, `OUT! Timber! ${bat} is bowled by ${bowl}.`], b);
      case "caught":
        return pick([`OUT! ${bat} holes out off ${bowl}, caught!`, `OUT! ${bowl} gets ${bat}, a simple catch.`], b);
      case "lbw":
        return pick([`OUT! ${bowl} traps ${bat} in front, lbw!`, `OUT! Plumb in front, ${bat} has to go, lbw.`], b);
      case "run out":
        return pick([`OUT! A mix-up and ${bat} is run out!`, `OUT! ${bat} is short of the crease, run out.`], b);
      case "stumped":
        return pick([`OUT! ${bat} is beaten and stumped off ${bowl}!`, `OUT! Quick work behind the stumps, ${bat} is stumped.`], b);
      default:
        return `OUT! ${bat} has to go, a wicket for ${bowl}.`;
    }
  }

  switch (b.extraType) {
    case "wide":
      return pick([`Wide! ${bowl} strays down the leg side.`, `Wide ball from ${bowl}, too far away from ${bat}.`], b);
    case "noball":
      return b.runs > 0
        ? `No-ball from ${bowl}, and ${bat} makes use of it for ${b.runs}!`
        : `No-ball from ${bowl}! A free hit is coming.`;
    case "bye":
      return `Byes! The ball beats everyone and they scamper through.`;
    case "legbye":
      return `Leg bye, the ball flicks off the pads of ${bat}.`;
  }

  switch (b.runs) {
    case 6:
      return pick([`SIX! ${bat} sends ${bowl} high into the stands!`, `SIX! ${bat} launches it over the ropes off ${bowl}!`], b);
    case 4:
      return pick([`FOUR! ${bat} finds the gap off ${bowl}.`, `FOUR! Cracked away by ${bat} to the boundary.`], b);
    case 3:
      return `${bat} races back for three.`;
    case 2:
      return pick([`${bat} pushes it into the gap and comes back for two.`, `Two runs as ${bat} turns it round the corner.`], b);
    case 1:
      return pick([`${bat} works it away for a single.`, `A quick single, ${bat} keeps the strike moving.`], b);
    default:
      return pick([`Dot ball. ${bowl} keeps ${bat} quiet.`, `No run. ${bat} defends solidly against ${bowl}.`], b);
  }
}

// Only these balls get a nicer line from the AI: wickets, boundaries and the last ball of an over.
// The rest keep the built-in line, which also keeps us far below a free model's daily quota.
export function isNotable(b: Pick<Ball, "isWicket" | "runs" | "isLegal" | "ballInOver">): boolean {
  return b.isWicket || b.runs >= 4 || (b.isLegal && b.ballInOver === 6);
}
