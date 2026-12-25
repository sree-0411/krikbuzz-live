import { getPool } from "@/server/db/pool";

export function post(url: string, body: unknown, token?: string): Request {
  return new Request(`http://test${url}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

export function get(url: string, token?: string): Request {
  return new Request(`http://test${url}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
}

export function ctx(id: string) {
  return { params: Promise.resolve({ id }) };
}

export async function resetUsers() {
  await getPool().query("TRUNCATE users CASCADE");
}

export async function resetMatches() {
  await getPool().query("TRUNCATE balls, predictions, chat_messages, moderation_reviews, matches CASCADE");
}

export async function createMatch(id: string, opts: { oversLimit?: number; looping?: boolean } = {}) {
  await getPool().query(
    "INSERT INTO matches (id, team_a, team_b, status, overs_limit, looping) VALUES ($1, 'India', 'Australia', 'live', $2, $3)",
    [id, opts.oversLimit ?? 20, opts.looping ?? false],
  );
}

// A fan account for tests. Returns the bearer token and the user id.
export async function makeFan(name: string, email = `${name.toLowerCase().replace(/\W+/g, "")}@example.com`) {
  const { POST: signup } = await import("@/app/api/auth/signup/route");
  const res = await signup(post("/api/auth/signup", { email, password: "password123", name }));
  const body = await res.json();
  return { token: body.token as string, id: body.user.id as string, name };
}
