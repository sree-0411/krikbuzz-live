import { handle, json } from "@/server/http";
import { requireAdmin } from "@/server/auth/guard";
import { listUsers } from "@/server/auth/users";

// Admin only: the list shown on the Admin screen.
export function GET(req: Request) {
  return handle(async () => {
    await requireAdmin(req);
    return json({ users: await listUsers() });
  });
}
