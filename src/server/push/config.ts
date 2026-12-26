// The server's signing keys for web push (VAPID). Without them, wicket alerts are simply off.
// Make a pair with: npx web-push generate-vapid-keys
export interface PushKeys {
  publicKey: string;
  privateKey: string;
  subject: string; // a contact address the push services can use: mailto:... or https://...
}

export function pushKeys(): PushKeys | null {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim();
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim();
  if (!publicKey || !privateKey) return null;
  const subject = process.env.VAPID_SUBJECT?.trim() || "mailto:admin@example.com";
  return { publicKey, privateKey, subject };
}
