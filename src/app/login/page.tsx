"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { api, errorText } from "@/lib/client/api";
import { Alert } from "@/components/ui";

function LoginForm() {
  const params = useSearchParams();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ mustChangePassword: boolean }>("/api/auth/login", { method: "POST", json: { username, password } });
      if (r.mustChangePassword) {
        window.location.href = "/change-password";
        return;
      }
      const next = params.get("next");
      window.location.href = next && next.startsWith("/") && !next.startsWith("//") ? next : "/";
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <form className="card login stack" onSubmit={submit}>
      <div>
        <h1>SAP Role Recommendation</h1>
        <p className="muted small">Advisory workbench for SAP Security Administrators. No changes are made in SAP.</p>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      <div className="field">
        <label htmlFor="u">Username</label>
        <input id="u" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required style={{ width: "100%" }} />
      </div>
      <div className="field">
        <label htmlFor="p">Password</label>
        <input id="p" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required style={{ width: "100%" }} />
      </div>
      <button className="primary" disabled={busy} type="submit" style={{ width: "100%", justifyContent: "center" }}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
      <p className="small muted">First time? Sign in as <code>admin</code> / <code>admin</code>. You will be asked to choose a new password straight away.</p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="login-wrap">
      <Suspense>
        <LoginForm />
      </Suspense>
    </div>
  );
}
