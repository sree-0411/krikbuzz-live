"use client";

import Link from "next/link";
import { useAuth } from "./AuthProvider";
import { Spinner } from "./ui/Spinner";

export function HomeContent() {
  const { user, loading } = useAuth();

  return (
    <div className="card home-hero">
      <h1>
        Every ball, <span className="hl">live</span>.
      </h1>
      <p className="home-sub">Ball-by-ball scores, AI commentary, over predictions and a fan chat, all in one place.</p>
      <ul className="feature-pills" aria-label="What you can do">
        <li>Live scorecard</li>
        <li>Predict the next over</li>
        <li>Fan chat</li>
        <li>Ask the match</li>
      </ul>

      {loading ? (
        <Spinner label="Checking your login…" />
      ) : user ? (
        <>
          <p role="status">
            You are logged in as <strong>{user.name}</strong> ({user.email}) with the role{" "}
            <span className={`badge badge-${user.role}`}>{user.role}</span>.
          </p>
          <p className="muted">Pick a match below to follow it live.</p>
          {user.role === "admin" && (
            <Link href="/admin" className="btn btn-accent">
              Manage users
            </Link>
          )}
        </>
      ) : (
        <div className="actions">
          <Link href="/signup" className="btn btn-accent">
            Sign up
          </Link>
          <Link href="/login" className="btn">
            Log in
          </Link>
        </div>
      )}
    </div>
  );
}
