import { ApiError, handle, json, readJson } from "@/server/http";
import { requireAdmin } from "@/server/auth/guard";
import { setRole } from "@/server/auth/users";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Admin only: promote a fan to admin, or demote an admin back to fan.
export function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    await requireAdmin(req);
    const { id } = await ctx.params;
    if (!UUID_RE.test(id)) throw new ApiError(404, "User not found");

    const body = await readJson(req);
    if (body.role !== "fan" && body.role !== "admin") {
      throw new ApiError(400, 'role must be "fan" or "admin"');
    }
    const user = await setRole(id, body.role);
    return json({ user });
  });
}
