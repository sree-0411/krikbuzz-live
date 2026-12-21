import { ApiError } from "../http";
import { getMatch, type MatchRow } from "./repo";

const ID_RE = /^[a-z0-9_-]{1,40}$/i;

export async function findMatchOr404(id: string): Promise<MatchRow> {
  const match = ID_RE.test(id) ? await getMatch(id) : null;
  if (!match) throw new ApiError(404, "Match not found");
  return match;
}
