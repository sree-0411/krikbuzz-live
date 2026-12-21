"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useAuth } from "./AuthProvider";

export function Header() {
  const { user, loading, logout } = useAuth();
  const router = useRouter();

  return (
    <header className="site-header">
      <div className="container header-inner">
        <Link href="/" className="brand">
          Krikbuzz <span>Live</span>
        </Link>
        <nav aria-label="Main">
          {loading ? null : user ? (
            <>
              {user.role === "admin" && <Link href="/admin">Admin</Link>}
              <span className="who" title={user.email}>
                {user.name} <span className={`badge badge-${user.role}`}>{user.role}</span>
              </span>
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => {
                  logout();
                  router.push("/");
                }}
              >
                Log out
              </button>
            </>
          ) : (
            <>
              <Link href="/login">Log in</Link>
              <Link href="/signup" className="btn btn-accent">
                Sign up
              </Link>
            </>
          )}
        </nav>
      </div>
    </header>
  );
}
