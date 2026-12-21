import { handle, json, readJson } from "@/server/http";
import { authenticate } from "@/server/auth/users";
import { signToken } from "@/server/auth/token";
import { str } from "@/server/auth/validate";

export function POST(req: Request) {
  return handle(async () => {
    const body = await readJson(req);
    const user = await authenticate(str(body.email).trim(), str(body.password));
    const token = await signToken({ sub: user.id, role: user.role });
    return json({ token, user });
  });
}
