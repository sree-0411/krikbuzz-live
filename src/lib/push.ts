// Browser-side helpers for wicket alerts (web push). Kept free of React so the tests can call them.

export type AlertSupport = "ok" | "unsupported" | "ios-install";

interface Env {
  userAgent: string;
  hasServiceWorker: boolean;
  hasPushManager: boolean;
  hasNotification: boolean;
  standalone: boolean; // opened from the home screen icon
}

// Can this browser receive wicket alerts? iPhones and iPads only allow web push for sites added
// to the home screen, so there we explain that instead of hiding the button.
export function alertSupport(env: Env): AlertSupport {
  if (env.hasServiceWorker && env.hasPushManager && env.hasNotification) return "ok";
  const apple = /iPhone|iPad|iPod/.test(env.userAgent) || (/Macintosh/.test(env.userAgent) && /Mobile/.test(env.userAgent));
  if (apple && !env.standalone) return "ios-install";
  return "unsupported";
}

export function browserEnv(): Env {
  const nav = navigator as Navigator & { standalone?: boolean };
  return {
    userAgent: nav.userAgent,
    hasServiceWorker: "serviceWorker" in nav,
    hasPushManager: "PushManager" in window,
    hasNotification: "Notification" in window,
    standalone: nav.standalone === true || window.matchMedia?.("(display-mode: standalone)").matches === true,
  };
}

// The server's public key comes as base64url text; the browser wants the raw bytes.
export function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const padded = (text + "=".repeat((4 - (text.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
