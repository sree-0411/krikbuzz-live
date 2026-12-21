import { getPool } from "@/server/db/pool";

// Deeper check than /api/health: can the server actually reach its database?
// (/api/health stays tiny and always answers, because hosts ping it constantly.)
export async function GET() {
  try {
    await getPool().query("SELECT 1");
    return Response.json({ status: "ok", database: "ok" });
  } catch (err) {
    console.error("readiness check failed:", err);
    return Response.json({ status: "degraded", database: "down" }, { status: 503 });
  }
}
