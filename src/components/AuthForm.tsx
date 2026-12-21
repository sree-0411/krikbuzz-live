"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { ApiClientError } from "@/lib/api";
import { useAuth } from "./AuthProvider";
import { GoogleButton } from "./GoogleButton";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const isSignup = mode === "signup";
  const { user, login, signup, loginWithGoogle } = useAuth();
  const router = useRouter();
  const ids = { name: useId(), email: useId(), password: useId(), error: useId() };

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Already logged in? Nothing to do here, go home.
  useEffect(() => {
    if (user) router.replace("/");
  }, [user, router]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      if (isSignup) await signup(name, email, password);
      else await login(email, password);
      router.push("/");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Something went wrong. Please try again.");
      setBusy(false);
    }
  }

  async function onGoogle(credential: string) {
    setError(null);
    setBusy(true);
    try {
      await loginWithGoogle(credential);
      router.push("/");
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Google sign-in failed. Please try again.");
      setBusy(false);
    }
  }

  return (
    <div className="card auth-card">
      <h1>{isSignup ? "Create your account" : "Welcome back"}</h1>
      <p className="muted">
        {isSignup ? "Join the match centre to predict, chat and climb the leaderboard." : "Log in to predict and chat."}
      </p>

      {/* role="alert" makes screen readers announce the message when it appears */}
      <div id={ids.error} role="alert" className={error ? "alert" : undefined}>
        {error}
      </div>

      <GoogleButton onCredential={onGoogle} text={isSignup ? "signup_with" : "signin_with"} />

      <form onSubmit={onSubmit} noValidate>
        {isSignup && (
          <div className="field">
            <label htmlFor={ids.name}>Name</label>
            <input
              id={ids.name}
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoComplete="name"
              maxLength={60}
              required
            />
          </div>
        )}
        <div className="field">
          <label htmlFor={ids.email}>Email</label>
          <input
            id={ids.email}
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            inputMode="email"
            required
          />
        </div>
        <div className="field">
          <label htmlFor={ids.password}>Password</label>
          <input
            id={ids.password}
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={isSignup ? "new-password" : "current-password"}
            aria-describedby={isSignup ? `${ids.password}-hint` : undefined}
            required
          />
          {isSignup && (
            <small id={`${ids.password}-hint`} className="muted">
              At least 8 characters.
            </small>
          )}
        </div>

        <button type="submit" className="btn btn-accent btn-block" disabled={busy}>
          {busy ? (isSignup ? "Creating account…" : "Logging in…") : isSignup ? "Sign up" : "Log in"}
        </button>
      </form>

      <p className="muted switch">
        {isSignup ? (
          <>
            Already have an account? <Link href="/login">Log in</Link>
          </>
        ) : (
          <>
            New here? <Link href="/signup">Create an account</Link>
          </>
        )}
      </p>
    </div>
  );
}
