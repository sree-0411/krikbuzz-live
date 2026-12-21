import { getPool } from "../db/pool";
import { ApiError } from "../http";
import { hashPassword, verifyPassword } from "./password";
import type { Role } from "./token";

export interface PublicUser {
  id: string;
  name: string;
  email: string;
  role: Role;
}

interface UserRow extends PublicUser {
  password_hash: string | null;
}

const COLUMNS = "id, name, email, role, password_hash";

function toPublic(row: UserRow): PublicUser {
  return { id: row.id, name: row.name, email: row.email, role: row.role };
}

// Signup ALWAYS creates a fan. There is deliberately no `role` argument here,
// so nobody can make themselves admin by sending an extra field.
export async function createFan(input: {
  name: string;
  email: string;
  password: string;
}): Promise<PublicUser> {
  const passwordHash = await hashPassword(input.password);
  try {
    const { rows } = await getPool().query<UserRow>(
      `INSERT INTO users (name, email, password_hash, role)
       VALUES ($1, $2, $3, 'fan') RETURNING ${COLUMNS}`,
      [input.name, input.email, passwordHash],
    );
    return toPublic(rows[0]);
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new ApiError(409, "An account with this email already exists");
    }
    throw err;
  }
}

// A real bcrypt hash of a random string. We compare against it when the email is unknown,
// so "wrong email" and "wrong password" take the same time and look the same to an attacker.
let dummyHash: Promise<string> | undefined;
function getDummyHash(): Promise<string> {
  dummyHash ??= hashPassword("not-a-real-password");
  return dummyHash;
}

export async function authenticate(email: string, password: string): Promise<PublicUser> {
  const { rows } = await getPool().query<UserRow>(
    `SELECT ${COLUMNS} FROM users WHERE lower(email) = lower($1)`,
    [email],
  );
  const user = rows[0];
  const ok = await verifyPassword(password, user?.password_hash ?? (await getDummyHash()));
  if (!user || !user.password_hash || !ok) {
    throw new ApiError(401, "Wrong email or password");
  }
  return toPublic(user);
}

// Used by the admin gate: always reads the role fresh from the database,
// so a demoted admin loses power immediately even if their token still says "admin".
export async function findUserById(id: string): Promise<PublicUser | null> {
  const { rows } = await getPool().query<UserRow>(
    `SELECT ${COLUMNS} FROM users WHERE id = $1`,
    [id],
  );
  return rows[0] ? toPublic(rows[0]) : null;
}

export async function listUsers(): Promise<PublicUser[]> {
  const { rows } = await getPool().query<UserRow>(
    `SELECT ${COLUMNS} FROM users ORDER BY created_at DESC LIMIT 200`,
  );
  return rows.map(toPublic);
}

export async function setRole(targetId: string, role: Role): Promise<PublicUser> {
  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    // Lock all admin rows so two simultaneous demotions can't both succeed
    // and leave the app with zero admins.
    const { rows: admins } = await client.query<{ id: string }>(
      "SELECT id FROM users WHERE role = 'admin' FOR UPDATE",
    );
    const { rows: found } = await client.query<UserRow>(
      `SELECT ${COLUMNS} FROM users WHERE id = $1 FOR UPDATE`,
      [targetId],
    );
    const target = found[0];
    if (!target) throw new ApiError(404, "User not found");

    if (target.role === "admin" && role === "fan" && admins.length <= 1) {
      throw new ApiError(409, "Cannot demote the last remaining admin");
    }

    const { rows } = await client.query<UserRow>(
      `UPDATE users SET role = $2 WHERE id = $1 RETURNING ${COLUMNS}`,
      [targetId, role],
    );
    await client.query("COMMIT");
    return toPublic(rows[0]);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}
