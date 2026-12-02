"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errorText, fmtDate } from "@/lib/client/api";
import { Alert, Spinner } from "@/components/ui";
import { useCan, useSession } from "@/components/shell";

interface U {
  id: string;
  username: string;
  display_name: string;
  roles: string[];
  active: boolean;
  locked_until: string | null;
  created_at: string;
}

const ROLES: [string, string][] = [
  ["security_admin", "Security Administrator — upload, analyse, approve, export"],
  ["auditor", "Auditor — read-only, export"],
  ["app_admin", "Application Administrator — configuration and users (no approval)"],
];

export default function Users() {
  const canManage = useCan("manageUsers");
  const me = useSession();
  const [users, setUsers] = useState<U[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [form, setForm] = useState({ username: "", displayName: "", password: "", roles: ["security_admin"] as string[] });

  const load = useCallback(() => {
    api<{ users: U[] }>("/api/users")
      .then((d) => setUsers(d.users))
      .catch((e) => setError(errorText(e)));
  }, []);
  useEffect(load, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setMsg(null);
    try {
      await api("/api/users", { method: "POST", json: form });
      setMsg(`User ${form.username} created.`);
      setForm({ username: "", displayName: "", password: "", roles: ["security_admin"] });
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  async function patch(id: string, body: Record<string, unknown>, done: string) {
    setError(null);
    setMsg(null);
    try {
      await api(`/api/users/${id}`, { method: "PATCH", json: body });
      setMsg(done);
      load();
    } catch (err) {
      setError(errorText(err));
    }
  }

  if (!canManage) return <Alert kind="info">Only Application Administrators can manage users.</Alert>;

  return (
    <div className="stack">
      <div className="pagehead">
        <div>
          <h1>Users</h1>
          <p className="muted">Segregation of duties: an Application Administrator cannot also be the approving Security Administrator (configurable).</p>
        </div>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {msg && <Alert kind="success">{msg}</Alert>}
      <form className="card stack" onSubmit={create}>
        <h2>Add user</h2>
        <div className="grid3">
          <div className="field">
            <label htmlFor="un">Username</label>
            <input id="un" value={form.username} onChange={(e) => setForm({ ...form, username: e.target.value.toLowerCase() })} required />
          </div>
          <div className="field">
            <label htmlFor="dn">Display name</label>
            <input id="dn" value={form.displayName} onChange={(e) => setForm({ ...form, displayName: e.target.value })} required />
          </div>
          <div className="field">
            <label htmlFor="pw">Initial password</label>
            <input id="pw" type="password" autoComplete="new-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} required />
            <div className="help">12+ characters with upper case, lower case and a digit.</div>
          </div>
        </div>
        <fieldset style={{ border: "none", padding: 0, margin: 0 }}>
          <legend className="small" style={{ fontWeight: 600 }}>
            Roles
          </legend>
          {ROLES.map(([k, l]) => (
            <label className="check" key={k}>
              <input type="checkbox" checked={form.roles.includes(k)} onChange={(e) => setForm({ ...form, roles: e.target.checked ? [...form.roles, k] : form.roles.filter((r) => r !== k) })} />
              <span>{l}</span>
            </label>
          ))}
        </fieldset>
        <div>
          <button className="primary" type="submit">
            Create user
          </button>
        </div>
      </form>
      <div className="card tight">
        {users === null ? (
          <div className="empty">
            <Spinner />
          </div>
        ) : (
          <table>
            <thead>
              <tr>
                <th>User</th>
                <th>Roles</th>
                <th>Status</th>
                <th>Created</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td>
                    <strong>{u.display_name}</strong>
                    <div className="mono small muted">{u.username}</div>
                  </td>
                  <td className="small">{u.roles.join(", ")}</td>
                  <td>
                    {u.active ? <span className="badge b-ok">✓ Active</span> : <span className="badge b-neutral">Inactive</span>}
                    {u.locked_until && new Date(u.locked_until) > new Date() && <span className="badge b-err">Locked</span>}
                  </td>
                  <td className="small">{fmtDate(u.created_at)}</td>
                  <td>
                    <div className="row">
                      {u.id !== me?.sub && (
                        <button className="sm" onClick={() => patch(u.id, { active: !u.active }, `${u.username} ${u.active ? "deactivated" : "activated"}.`)}>
                          {u.active ? "Deactivate" : "Activate"}
                        </button>
                      )}
                      <button className="sm" onClick={() => patch(u.id, { unlock: true }, `${u.username} unlocked.`)}>
                        Unlock
                      </button>
                      <button
                        className="sm"
                        onClick={() => {
                          const pw = window.prompt(`New password for ${u.username} (12+ chars, upper, lower, digit):`);
                          if (pw) patch(u.id, { password: pw }, `Password changed for ${u.username}.`);
                        }}
                      >
                        Reset password
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
