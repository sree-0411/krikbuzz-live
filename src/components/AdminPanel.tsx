"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ApiClientError, apiFetch } from "@/lib/api";
import { useAuth, type User } from "./AuthProvider";
import { Spinner } from "./ui/Spinner";

type Status = "loading" | "ready" | "error";

export function AdminPanel() {
  const { user, token, loading } = useAuth();
  const [users, setUsers] = useState<User[]>([]);
  const [status, setStatus] = useState<Status>("loading");
  const [message, setMessage] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);

  const isAdmin = user?.role === "admin";

  // Bumping this number makes the effect below fetch the list again.
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!isAdmin) return;
    let cancelled = false;
    apiFetch<{ users: User[] }>("/api/users", { token })
      .then((res) => {
        if (cancelled) return;
        setUsers(res.users);
        setStatus("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        setMessage({ kind: "error", text: err instanceof ApiClientError ? err.message : "Could not load users" });
        setStatus("error");
      });
    return () => {
      cancelled = true;
    };
  }, [isAdmin, token, reloadKey]);

  async function changeRole(target: User, role: User["role"]) {
    setPendingId(target.id);
    setMessage(null);
    try {
      await apiFetch(`/api/users/${target.id}/role`, { body: { role }, token });
      setMessage({ kind: "ok", text: `${target.name} is now ${role === "admin" ? "an admin" : "a fan"}.` });
      setReloadKey((k) => k + 1);
    } catch (err) {
      setMessage({ kind: "error", text: err instanceof ApiClientError ? err.message : "Could not change the role" });
    } finally {
      setPendingId(null);
    }
  }

  if (loading) return <Spinner label="Checking your login…" />;
  if (!user) {
    return (
      <div className="card">
        <h1>Admin</h1>
        <p>
          Please <Link href="/login">log in</Link> first.
        </p>
      </div>
    );
  }
  if (!isAdmin) {
    return (
      <div className="card">
        <h1>Admin</h1>
        <p className="alert">This page is for admins only.</p>
        <Link href="/">Back home</Link>
      </div>
    );
  }

  return (
    <div className="card">
      <h1>Manage users</h1>
      <p className="muted">Promote a fan to admin, or make an admin a fan again.</p>

      <div role="status" className={message ? (message.kind === "ok" ? "notice" : "alert") : undefined}>
        {message?.text}
      </div>

      {status === "loading" && <Spinner label="Loading users…" />}
      {status === "error" && (
        <button type="button" className="btn" onClick={() => {
            setStatus("loading");
            setMessage(null);
            setReloadKey((k) => k + 1);
          }}>
          Try again
        </button>
      )}
      {status === "ready" && users.length === 0 && <p className="muted">No users yet.</p>}
      {status === "ready" && users.length > 0 && (
        <ul className="user-list">
          {users.map((u) => (
            <li key={u.id}>
              <div>
                <strong>{u.name}</strong> {u.id === user.id && <span className="muted">(you)</span>}
                <div className="muted small">{u.email}</div>
              </div>
              <span className={`badge badge-${u.role}`}>{u.role}</span>
              <button
                type="button"
                className="btn"
                disabled={pendingId === u.id}
                onClick={() => changeRole(u, u.role === "admin" ? "fan" : "admin")}
                aria-label={`${u.role === "admin" ? "Make fan" : "Make admin"}: ${u.name}`}
              >
                {u.role === "admin" ? "Make fan" : "Make admin"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
