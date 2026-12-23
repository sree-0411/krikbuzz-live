"use client";

import Link from "next/link";
import { useAuth } from "./AuthProvider";
import { Spinner } from "./ui/Spinner";

export function HomeContent() {
  const { user, loading } = useAuth();

  return (
    <div className="card">
      <h1>Krikbuzz Live</h1>
      <p className="muted">A live cricket match centre: ball-by-ball scores, predictions, chat and AI commentary.</p>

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
