import { handle, json } from "@/server/http";
import { requireUser } from "@/server/auth/guard";

// "Who am I?" The screens use this to restore a login after a page refresh.
export function GET(req: Request) {
  return handle(async () => json({ user: await requireUser(req) }));
}
