"use client";

import { useState } from "react";
import { api, errorText } from "@/lib/client/api";
import { Alert } from "@/components/ui";

export default function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (next !== repeat) {
      setError("The two new passwords do not match");
      return;
    }
    setBusy(true);
    try {
      await api("/api/auth/password", { method: "POST", json: { currentPassword: current, newPassword: next } });
      window.location.href = "/";
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <div className="login-wrap">
      <form className="card login stack" onSubmit={submit}>
        <div>
          <h1>Choose a new password</h1>
          <p className="muted small">This app holds SAP security data on a public URL, so the initial password must be replaced before you continue.</p>
        </div>
        {error && <Alert kind="error">{error}</Alert>}
        <div className="field">
          <label htmlFor="c">Current password</label>
          <input id="c" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} required style={{ width: "100%" }} />
        </div>
        <div className="field">
          <label htmlFor="n">New password</label>
          <input id="n" type="password" autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} required style={{ width: "100%" }} />
          <div className="help">At least 12 characters, with an upper-case letter, a lower-case letter and a digit.</div>
        </div>
        <div className="field">
          <label htmlFor="r">Repeat new password</label>
          <input id="r" type="password" autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} required style={{ width: "100%" }} />
        </div>
        <button className="primary" type="submit" disabled={busy} style={{ width: "100%", justifyContent: "center" }}>
          {busy ? "Saving…" : "Save and continue"}
        </button>
      </form>
    </div>
  );
}
