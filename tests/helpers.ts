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
