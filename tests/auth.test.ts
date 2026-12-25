import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getPool } from "@/server/db/pool";
import { GET as health } from "@/app/api/health/route";
import { GET as ready } from "@/app/api/ready/route";
import { POST as signup } from "@/app/api/auth/signup/route";
import { POST as login } from "@/app/api/auth/login/route";
import { GET as me } from "@/app/api/auth/me/route";
import { GET as listUsersRoute } from "@/app/api/users/route";
import { POST as changeRole } from "@/app/api/users/[id]/role/route";
import { signToken, verifyToken } from "@/server/auth/token";
import { hashPassword, verifyPassword } from "@/server/auth/password";
import { ctx, get, post, resetUsers } from "./helpers";

async function register(email: string, name = "Test Fan", password = "password123") {
  const res = await signup(post("/api/auth/signup", { email, password, name }));
  return { res, body: await res.json() };
}

async function makeAdmin(email: string) {
  const { body } = await register(email, "Admin");
  await getPool().query("UPDATE users SET role = 'admin' WHERE id = $1", [body.user.id]);
  // log in again so the token carries the new role
  const res = await login(post("/api/auth/login", { email, password: "password123" }));
  return (await res.json()) as { token: string; user: { id: string } };
}

beforeEach(resetUsers);
afterAll(async () => {
  await getPool().end();
});

describe("health", () => {
  it("returns ok", async () => {
    expect(await health().json()).toEqual({ status: "ok" });
  });
});

describe("ready", () => {
  it("reports the database is reachable", async () => {
    const res = await ready();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", database: "ok" });
  });
});

describe("password and token basics", () => {
  it("salts: same password gives different hashes, both verify", async () => {
    const a = await hashPassword("password123");
    const b = await hashPassword("password123");
    expect(a).not.toBe(b);
    expect(await verifyPassword("password123", a)).toBe(true);
    expect(await verifyPassword("wrong-password", a)).toBe(false);
  });

  it("round-trips a token and rejects a tampered one", async () => {
    const token = await signToken({ sub: "abc", role: "admin" });
    expect(await verifyToken(token)).toEqual({ sub: "abc", role: "admin" });
    // Change one character in the middle of the signature (the last characters
    // of base64 can carry unused bits, so changing them is not always a change).
    const i = token.lastIndexOf(".") + 10;
    const tampered = token.slice(0, i) + (token[i] === "A" ? "B" : "A") + token.slice(i + 1);
    expect(await verifyToken(tampered)).toBeNull();
    expect(await verifyToken("not-a-token")).toBeNull();
  });
});

describe("signup and login", () => {
  it("signs up and returns a token and user without the password", async () => {
    const { res, body } = await register("fan@example.com");
    expect(res.status).toBe(201);
    expect(body.token).toBeTruthy();
    expect(body.user).toMatchObject({ email: "fan@example.com", name: "Test Fan", role: "fan" });
    expect(JSON.stringify(body)).not.toContain("password");
  });

  it("ignores a role sent at signup (always fan)", async () => {
    const res = await signup(
      post("/api/auth/signup", { email: "sneaky@example.com", password: "password123", name: "S", role: "admin" }),
    );
    expect((await res.json()).user.role).toBe("fan");
  });

  it("rejects duplicate emails (any letter case) with 409", async () => {
    await register("dup@example.com");
    const { res } = await register("DUP@example.com");
    expect(res.status).toBe(409);
  });

  it("rejects bad input with 400", async () => {
    const bad = await signup(post("/api/auth/signup", { email: "nope", password: "short", name: "" }));
    expect(bad.status).toBe(400);
  });

  it("logs in with the right password, rejects the wrong one with 401", async () => {
    await register("fan@example.com");
    const ok = await login(post("/api/auth/login", { email: "fan@example.com", password: "password123" }));
    expect(ok.status).toBe(200);
    expect((await ok.json()).token).toBeTruthy();

    const wrong = await login(post("/api/auth/login", { email: "fan@example.com", password: "nope-nope-nope" }));
    expect(wrong.status).toBe(401);
    const unknown = await login(post("/api/auth/login", { email: "ghost@example.com", password: "password123" }));
    expect(unknown.status).toBe(401);
  });

  it("/me needs a valid bearer token", async () => {
    const { body } = await register("fan@example.com");
    expect((await me(get("/api/auth/me"))).status).toBe(401);
    expect((await me(get("/api/auth/me", "garbage"))).status).toBe(401);
    const res = await me(get("/api/auth/me", body.token));
    expect((await res.json()).user.email).toBe("fan@example.com");
  });
});

describe("roles are enforced on the server", () => {
  it("a fan gets 403 when changing roles, and no token gets 401", async () => {
    const fan = (await register("fan@example.com")).body;
    const other = (await register("other@example.com")).body;

    const forbidden = await changeRole(
      post(`/api/users/${other.user.id}/role`, { role: "admin" }, fan.token),
      ctx(other.user.id),
    );
    expect(forbidden.status).toBe(403);

    const anon = await changeRole(post(`/api/users/${other.user.id}/role`, { role: "admin" }), ctx(other.user.id));
    expect(anon.status).toBe(401);
  });

  it("an admin can promote a fan and demote them again", async () => {
    const admin = await makeAdmin("admin@example.com");
    const fan = (await register("fan@example.com")).body;

    const up = await changeRole(post(`/api/users/${fan.user.id}/role`, { role: "admin" }, admin.token), ctx(fan.user.id));
    expect(up.status).toBe(200);
    expect((await up.json()).user.role).toBe("admin");

    const down = await changeRole(post(`/api/users/${fan.user.id}/role`, { role: "fan" }, admin.token), ctx(fan.user.id));
    expect((await down.json()).user.role).toBe("fan");
  });

  it("refuses to demote the last admin", async () => {
    const admin = await makeAdmin("admin@example.com");
    const res = await changeRole(post(`/api/users/${admin.user.id}/role`, { role: "fan" }, admin.token), ctx(admin.user.id));
    expect(res.status).toBe(409);
  });

  it("a demoted admin loses power immediately, even with an old admin token", async () => {
    const first = await makeAdmin("first@example.com");
    const second = await makeAdmin("second@example.com");

    await changeRole(post(`/api/users/${second.user.id}/role`, { role: "fan" }, first.token), ctx(second.user.id));

    const res = await changeRole(post(`/api/users/${first.user.id}/role`, { role: "fan" }, second.token), ctx(first.user.id));
    expect(res.status).toBe(403);
  });

  it("only admins can list users", async () => {
    const admin = await makeAdmin("admin@example.com");
    const fan = (await register("fan@example.com")).body;
    expect((await listUsersRoute(get("/api/users"))).status).toBe(401);
    expect((await listUsersRoute(get("/api/users", fan.token))).status).toBe(403);
    const res = await listUsersRoute(get("/api/users", admin.token));
    const { users } = await res.json();
    expect(users).toHaveLength(2);
    expect(JSON.stringify(users)).not.toContain("password");
  });

  it("validates the role value and the user id", async () => {
    const admin = await makeAdmin("admin@example.com");
    const badRole = await changeRole(post(`/api/users/${admin.user.id}/role`, { role: "superuser" }, admin.token), ctx(admin.user.id));
    expect(badRole.status).toBe(400);
    const badId = await changeRole(post("/api/users/not-a-uuid/role", { role: "fan" }, admin.token), ctx("not-a-uuid"));
    expect(badId.status).toBe(404);
  });
});
