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
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" className="brand-ball">
            <circle cx="12" cy="12" r="10" fill="#e23b3b" />
            <path
              d="M7 4.6c2.2 2 3.4 4.6 3.4 7.4S9.2 17.4 7 19.4M17 4.6c-2.2 2-3.4 4.6-3.4 7.4s1.2 5.4 3.4 7.4"
              fill="none"
              stroke="#fff"
              strokeWidth="1.3"
              strokeDasharray="1.6 1.4"
            />
          </svg>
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
