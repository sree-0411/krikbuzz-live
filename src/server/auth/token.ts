import { SignJWT, jwtVerify } from "jose";
import { jwtSecret } from "../config";

export type Role = "fan" | "admin";
export interface TokenPayload {
  sub: string; // user id
  role: Role;
}

// The token is the "wristband" the phone shows on every request.
export function signToken(payload: TokenPayload): Promise<string> {
  return new SignJWT({ role: payload.role })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(payload.sub)
    .setIssuedAt()
    .setExpirationTime("7d")
    .sign(jwtSecret());
}

export async function verifyToken(token: string): Promise<TokenPayload | null> {
  try {
    const { payload } = await jwtVerify(token, jwtSecret(), { algorithms: ["HS256"] });
    if (typeof payload.sub !== "string") return null;
    if (payload.role !== "fan" && payload.role !== "admin") return null;
    return { sub: payload.sub, role: payload.role };
  } catch {
    return null; // expired, tampered with, or garbage
  }
}
