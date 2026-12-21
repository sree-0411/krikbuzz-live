import { handle, json, readJson } from "@/server/http";
import { createFan } from "@/server/auth/users";
import { signToken } from "@/server/auth/token";
import { validEmail, validName, validPassword } from "@/server/auth/validate";

export function POST(req: Request) {
  return handle(async () => {
    const body = await readJson(req);
    // Any `role` field in the body is ignored on purpose: everyone starts as a fan.
    const user = await createFan({
      name: validName(body.name),
      email: validEmail(body.email),
      password: validPassword(body.password),
    });
    const token = await signToken({ sub: user.id, role: user.role });
    return json({ token, user }, 201);
  });
}
