import { ApiError, handle, json, readJson } from "@/server/http";
import { verifyGoogleCredential } from "@/server/auth/google";
import { loginWithGoogle } from "@/server/auth/users";
import { signToken } from "@/server/auth/token";

// The browser sends the credential Google gave it. We verify it, then answer
// with the same { token, user } as a normal login.
export function POST(req: Request) {
  return handle(async () => {
    const { credential } = await readJson(req);
    if (typeof credential !== "string" || credential.length < 20 || credential.length > 4096) {
      throw new ApiError(400, "Missing Google credential");
    }
    const profile = await verifyGoogleCredential(credential);
    const user = await loginWithGoogle(profile);
    const token = await signToken({ sub: user.id, role: user.role });
    return json({ token, user });
  });
}
