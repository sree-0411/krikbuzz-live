import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair, type JWTVerifyGetKey } from "jose";
import { getPool } from "@/server/db/pool";
import { verifyGoogleCredential } from "@/server/auth/google";
import { loginWithGoogle } from "@/server/auth/users";
import { POST as googleRoute } from "@/app/api/auth/google/route";
import { post, resetUsers } from "./helpers";

const CLIENT_ID = "test-client.apps.googleusercontent.com";

// We play the role of Google: our own key pair signs the tokens.
let keys: JWTVerifyGetKey;
let privateKey: CryptoKey;
let otherKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256");
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair("RS256")).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };
  keys = createLocalJWKSet({ keys: [jwk] });
});

function credential(claims: Record<string, unknown> = {}, opts: { aud?: string; iss?: string; exp?: string; key?: CryptoKey } = {}) {
  return new SignJWT({ email: "sam@gmail.com", email_verified: true, name: "Sam Fan", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setSubject("google-sub-1")
    .setIssuer(opts.iss ?? "https://accounts.google.com")
    .setAudience(opts.aud ?? CLIENT_ID)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "1h")
    .sign(opts.key ?? privateKey);
}

const verify = (c: string) => verifyGoogleCredential(c, { clientId: CLIENT_ID, keys });

beforeEach(resetUsers);
afterAll(async () => {
  await getPool().end();
});

describe("verifying Google's token", () => {
  it("accepts a valid token and returns the profile", async () => {
    expect(await verify(await credential())).toEqual({ sub: "google-sub-1", email: "sam@gmail.com", name: "Sam Fan" });
  });

  it("rejects a token made for a different app", async () => {
    await expect(verify(await credential({}, { aud: "someone-else.apps.googleusercontent.com" }))).rejects.toMatchObject({ status: 401 });
  });

  it("rejects a wrong issuer, an expired token and a forged signature", async () => {
    await expect(verify(await credential({}, { iss: "https://evil.example.com" }))).rejects.toMatchObject({ status: 401 });
    await expect(verify(await credential({}, { exp: "-1m" }))).rejects.toMatchObject({ status: 401 });
    await expect(verify(await credential({}, { key: otherKey }))).rejects.toMatchObject({ status: 401 });
  });

  it("rejects an unverified Google email", async () => {
    await expect(verify(await credential({ email_verified: false }))).rejects.toMatchObject({ status: 401 });
  });
});

describe("Google login creates and finds users", () => {
  const profile = { sub: "google-sub-1", email: "sam@gmail.com", name: "Sam Fan" };

  it("creates a new fan, and the same person next time gets the same account", async () => {
    const first = await loginWithGoogle(profile);
    expect(first).toMatchObject({ email: "sam@gmail.com", name: "Sam Fan", role: "fan" });
    const again = await loginWithGoogle(profile);
    expect(again.id).toBe(first.id);
  });

  it("links to an existing account with the same email, without changing its role", async () => {
    const { rows } = await getPool().query(
      "INSERT INTO users (name, email, password_hash, role) VALUES ('Sam', 'sam@gmail.com', 'x', 'admin') RETURNING id",
    );
    const user = await loginWithGoogle(profile);
    expect(user.id).toBe(rows[0].id);
    expect(user.role).toBe("admin");
  });

  it("the Google endpoint rejects a bad credential and a missing one", async () => {
    expect((await googleRoute(post("/api/auth/google", {}))).status).toBe(400);
    const bad = await googleRoute(post("/api/auth/google", { credential: "this.is.not-a-real-token-at-all" }));
    expect(bad.status).toBe(401);
  });
});
