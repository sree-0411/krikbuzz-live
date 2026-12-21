import { ApiError } from "../http";
import { findUserById, type PublicUser } from "./users";
import { verifyToken } from "./token";

// Reads "Authorization: Bearer <token>", checks it, and returns the real user from the database.
export async function requireUser(req: Request): Promise<PublicUser> {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/i.exec(header);
  if (!match) throw new ApiError(401, "Please log in first");

  const payload = await verifyToken(match[1]);
  if (!payload) throw new ApiError(401, "Your login has expired. Please log in again");

  const user = await findUserById(payload.sub);
  if (!user) throw new ApiError(401, "This account no longer exists");
  return user;
}

// The role comes from the database (via requireUser), not from the token's claim.
export async function requireAdmin(req: Request): Promise<PublicUser> {
  const user = await requireUser(req);
  if (user.role !== "admin") throw new ApiError(403, "Admins only");
  return user;
}
