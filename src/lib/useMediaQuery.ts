"use client";

import { useSyncExternalStore } from "react";

// true while the screen matches a CSS media query, e.g. "(min-width: 1100px)".
// Kept in step with the CSS that uses the same query, so code and layout always agree.
export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", onChange);
      return () => mq.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
    () => false, // on the server: assume the small screen
  );
}
