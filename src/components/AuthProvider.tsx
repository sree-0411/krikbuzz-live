"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";

export interface User {
  id: string;
  name: string;
  email: string;
  role: "fan" | "admin";
}

interface AuthState {
  user: User | null;
  token: string | null;
  loading: boolean; // true until we know whether someone is logged in
  login(email: string, password: string): Promise<void>;
  signup(name: string, email: string, password: string): Promise<void>;
  loginWithGoogle(credential: string): Promise<void>;
  logout(): void;
}

const KEY = "krikbuzz_token";
const CHANGED = "krikbuzz-token-changed";

// The token lives in the browser's localStorage. useSyncExternalStore lets React
// follow it safely (and across tabs) without a flash of the wrong screen.
function subscribe(callback: () => void) {
  window.addEventListener("storage", callback);
  window.addEventListener(CHANGED, callback);
  return () => {
    window.removeEventListener("storage", callback);
    window.removeEventListener(CHANGED, callback);
  };
}
const readToken = () => localStorage.getItem(KEY);
const unknownOnServer = () => undefined;

function writeToken(token: string | null) {
  if (token) localStorage.setItem(KEY, token);
  else localStorage.removeItem(KEY);
  window.dispatchEvent(new Event(CHANGED));
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  // undefined = still unknown (first paint), null = logged out, string = has a token
  const token = useSyncExternalStore<string | null | undefined>(subscribe, readToken, unknownOnServer);
  const [fetched, setFetched] = useState<{ token: string; user: User | null } | null>(null);

  // When there is a token we have not checked yet, ask the server who it belongs to.
  useEffect(() => {
    if (!token || fetched?.token === token) return;
    let cancelled = false;
    apiFetch<{ user: User }>("/api/auth/me", { token })
      .then(({ user }) => !cancelled && setFetched({ token, user }))
      .catch((err) => {
        if (cancelled) return;
        // 401 means the token is expired or invalid: forget it.
        if (err instanceof ApiClientError && err.status === 401) writeToken(null);
        else setFetched({ token, user: null });
      });
    return () => {
      cancelled = true;
    };
  }, [token, fetched]);

  const user = token && fetched?.token === token ? fetched.user : null;
  const loading = token === undefined || (!!token && fetched?.token !== token);

  const accept = useCallback((res: { token: string; user: User }) => {
    setFetched({ token: res.token, user: res.user });
    writeToken(res.token);
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      token: token ?? null,
      loading,
      async login(email, password) {
        accept(await apiFetch("/api/auth/login", { body: { email, password } }));
      },
      async signup(name, email, password) {
        accept(await apiFetch("/api/auth/signup", { body: { name, email, password } }));
      },
      async loginWithGoogle(credential) {
        accept(await apiFetch("/api/auth/google", { body: { credential } }));
      },
      logout() {
        writeToken(null);
      },
    }),
    [user, token, loading, accept],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
