import { handle, json } from "@/server/http";
import { pushKeys } from "@/server/push/config";

// The public half of the server's push signing key. Browsers need it to sign up for wicket alerts.
// { publicKey: null } means alerts are not set up on this server, and the page hides the button.
export function GET() {
  return handle(async () => json({ publicKey: pushKeys()?.publicKey ?? null }));
}
