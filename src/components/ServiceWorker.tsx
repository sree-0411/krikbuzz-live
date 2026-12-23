"use client";

import { useEffect } from "react";

// Installs the offline helper (public/sw.js) in production builds.
// In development it removes any copy left over from a production run on this machine,
// so saved pages never hide the code you are editing.
export function ServiceWorker() {
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    if (process.env.NODE_ENV !== "production") {
      navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()));
      return;
    }
    navigator.serviceWorker
      .register("/sw.js", { scope: "/", updateViaCache: "none" })
      .then(() => navigator.serviceWorker.ready)
      .then((reg) => {
        // This page loaded before the helper was ready, so tell it what we loaded and it saves
        // what its rules allow (our scripts, this page, the public match data). Give the page
        // a few seconds first so the scorecard has been fetched.
        setTimeout(() => {
          const urls = performance
            .getEntriesByType("resource")
            .map((e) => e.name)
            .filter((u) => u.startsWith(location.origin));
          reg.active?.postMessage({ type: "save", page: location.href, urls });
        }, 3000);
      })
      .catch(() => {
        // offline support is a bonus: the app works the same without it
      });
  }, []);
  return null;
}
