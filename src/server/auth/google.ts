import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { ApiError } from "../http";

// Google signs the "credential" it hands to the browser. We never trust the browser's word
// for who someone is: we check Google's signature ourselves, plus who it was issued for.
const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];

let remoteKeys: JWTVerifyGetKey | undefined;
function googleKeys(): JWTVerifyGetKey {
  remoteKeys ??= createRemoteJWKSet(new URL("https://www.googleapis.com/oauth2/v3/certs"));
  return remoteKeys;
}

export interface GoogleProfile {
  sub: string; // Google's permanent id for this person
  email: string;
  name: string;
}

export async function verifyGoogleCredential(
  credential: string,
  options: { clientId?: string; keys?: JWTVerifyGetKey } = {},
): Promise<GoogleProfile> {
  const clientId = options.clientId ?? process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;
  if (!clientId) throw new ApiError(503, "Google sign-in is not set up on this server");

  let payload;
  try {
    ({ payload } = await jwtVerify(credential, options.keys ?? googleKeys(), {
      issuer: GOOGLE_ISSUERS,
      audience: clientId, // must have been issued for OUR app, not someone else's
      algorithms: ["RS256"],
    }));
  } catch {
    throw new ApiError(401, "Google sign-in failed. Please try again");
  }

  const { sub, email, email_verified: verified, name } = payload as Record<string, unknown>;
  if (typeof sub !== "string" || typeof email !== "string" || verified !== true) {
    throw new ApiError(401, "Your Google email is not verified");
  }
  const displayName = (typeof name === "string" && name.trim()) || email.split("@")[0];
  return { sub, email: email.toLowerCase(), name: displayName.slice(0, 60) };
}
