"use client";

import Script from "next/script";
import { useEffect, useRef } from "react";

const CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID;

// The small part of Google's script that we use
declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize(config: { client_id: string; callback: (response: { credential: string }) => void }): void;
          renderButton(element: HTMLElement, options: Record<string, unknown>): void;
        };
      };
    };
  }
}

// Shows Google's own "Sign in with Google" button. When the person picks an account,
// Google gives us a signed credential, which we pass up to be checked by our server.
export function GoogleButton({
  onCredential,
  text,
}: {
  onCredential: (credential: string) => void;
  text: "signin_with" | "signup_with";
}) {
  const holder = useRef<HTMLDivElement>(null);
  const latest = useRef(onCredential);
  useEffect(() => {
    latest.current = onCredential;
  });

  function render() {
    const el = holder.current;
    if (!CLIENT_ID || !window.google || !el) return;
    window.google.accounts.id.initialize({
      client_id: CLIENT_ID,
      callback: (response) => latest.current(response.credential),
    });
    el.replaceChildren();
    window.google.accounts.id.renderButton(el, {
      theme: "outline",
      size: "large",
      text,
      shape: "rectangular",
      width: Math.min(340, el.clientWidth || 340),
    });
  }

  // Not set up? Show nothing instead of a broken button.
  if (!CLIENT_ID) return null;

  return (
    <>
      {/* onReady also fires when we come back to a page and the script is already loaded */}
      <Script src="https://accounts.google.com/gsi/client" strategy="afterInteractive" onReady={render} />
      <div ref={holder} className="google-slot" aria-label="Sign in with Google" />
    </>
  );
}
