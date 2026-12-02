import React, { useEffect, useState } from 'react';
import { Users, Shield, Database, UserPlus } from 'lucide-react';
import { apiFetch, formatLocalTime } from '../utils/api';

export function AdminSettingsView({ students }) {
  const [users, setUsers] = useState([]);
  const [logs, setLogs] = useState([]);
  const [retentionDays, setRetentionDays] = useState(30);
  const [statusMsg, setStatusMsg] = useState('');
  const [error, setError] = useState('');

  const [newUser, setNewUser] = useState({
    name: '',
    email: '',
    role: 'security',
    password: '',
    studentIds: [],
  });

  async function loadAll() {
    setError('');
    try {
      const [uRes, rRes, aRes] = await Promise.all([
        apiFetch('/api/users'),
        apiFetch('/api/settings/retention'),
        apiFetch('/api/audit-logs?limit=100'),
      ]);
      setUsers(uRes.users || []);
      setRetentionDays(rRes.locationRetentionDays ?? 30);
      setLogs(aRes.logs || []);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function handleSaveRetention(e) {
    e.preventDefault();
    setError('');
    setStatusMsg('');
    try {
      const res = await apiFetch('/api/settings/retention', {
        method: 'PUT',
        body: JSON.stringify({ locationRetentionDays: Number(retentionDays) }),
      });
      setStatusMsg(
        `Retention updated to ${res.locationRetentionDays} days (${res.purgedLocationRows} expired row(s) purged).`
      );
      loadAll();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleCreateUser(e) {
    e.preventDefault();
    setError('');
    setStatusMsg('');
    try {
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify(newUser),
      });
      setNewUser({ name: '', email: '', role: 'security', password: '', studentIds: [] });
      setStatusMsg('User created successfully.');
      loadAll();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleToggleActive(user) {
    setError('');
    try {
      await apiFetch(`/api/users/${user.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !user.isActive }),
      });
      loadAll();
    } catch (err) {
      setError(err.message);
    }
  }

  function toggleStudentLink(sid) {
    setNewUser((prev) => {
      const exists = prev.studentIds.includes(sid);
      return {
        ...prev,
        studentIds: exists ? prev.studentIds.filter((x) => x !== sid) : [...prev.studentIds, sid],
      };
    });
  }

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-slate-100">Administration, Retention &amp; Audit Log</h2>
        <p className="text-xs text-slate-400">
          Manage user accounts, location history retention policy, and security audit trail.
        </p>
      </div>

      {error && (
        <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg p-3">
          {error}
        </div>
      )}
      {statusMsg && (
        <div className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-3">
          {statusMsg}
        </div>
      )}

      {/* Location Retention Policy */}
      <form
        onSubmit={handleSaveRetention}
        className="bg-slate-900 border border-slate-800 rounded-xl p-4 flex flex-wrap items-end justify-between gap-4"
      >
        <div className="space-y-1">
          <div className="text-sm font-semibold text-slate-200 flex items-center gap-2">
            <Database className="w-4 h-4 text-sky-400" />
            Location History Retention
          </div>
          <p className="text-xs text-slate-400">
            Default is 30 days. Records older than this threshold are deleted automatically.
          </p>
        </div>
        <div className="flex items-end gap-2">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Days to Retain</label>
            <input
              type="number"
              min={1}
              max={3650}
              value={retentionDays}
              onChange={(e) => setRetentionDays(e.target.value)}
              className="w-28 bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white cursor-pointer"
          >
            Save &amp; Purge Old Data
          </button>
        </div>
      </form>

      {/* Create User */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl p-4 space-y-4">
        <h3 className="text-sm font-semibold text-slate-200 flex items-center gap-2">
          <UserPlus className="w-4 h-4 text-sky-400" />
          Create Dashboard User
        </h3>
        <form onSubmit={handleCreateUser} className="grid gap-3 sm:grid-cols-4 items-end">
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Name</label>
            <input
              type="text"
              required
              value={newUser.name}
              onChange={(e) => setNewUser((p) => ({ ...p, name: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Email</label>
            <input
              type="email"
              required
              value={newUser.email}
              onChange={(e) => setNewUser((p) => ({ ...p, email: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Role</label>
            <select
              value={newUser.role}
              onChange={(e) => setNewUser((p) => ({ ...p, role: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100"
            >
              <option value="security">Security</option>
              <option value="admin">Admin</option>
              <option value="parent">Parent / Guardian</option>
            </select>
          </div>
          <div>
            <label className="block text-[11px] text-slate-400 mb-1">Password (min 8 chars)</label>
            <input
              type="password"
              required
              minLength={8}
              value={newUser.password}
              onChange={(e) => setNewUser((p) => ({ ...p, password: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100"
            />
          </div>

          {newUser.role === 'parent' && (
            <div className="sm:col-span-4 flex flex-wrap items-center gap-3 pt-1">
              <span className="text-xs text-slate-400">Link Child(ren):</span>
              {students.map((s) => (
                <label key={s.id} className="inline-flex items-center gap-1.5 text-xs text-slate-200">
                  <input
                    type="checkbox"
                    checked={newUser.studentIds.includes(s.id)}
                    onChange={() => toggleStudentLink(s.id)}
                  />
                  {s.fullName}
                </label>
              ))}
            </div>
          )}

          <div className="sm:col-span-4">
            <button
              type="submit"
              className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
            >
              Create User
            </button>
          </div>
        </form>
      </div>

      {/* Users Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2 text-sm font-semibold text-slate-200">
          <Users className="w-4 h-4 text-sky-400" />
          Users ({users.length})
        </div>
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="px-4 py-2.5">Name</th>
              <th className="px-4 py-2.5">Email</th>
              <th className="px-4 py-2.5">Role</th>
              <th className="px-4 py-2.5">Status</th>
              <th className="px-4 py-2.5">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {users.map((u) => (
              <tr key={u.id}>
                <td className="px-4 py-2.5 font-medium text-slate-200">{u.name}</td>
                <td className="px-4 py-2.5 text-slate-300">{u.email}</td>
                <td className="px-4 py-2.5 uppercase font-semibold text-sky-300">{u.role}</td>
                <td className="px-4 py-2.5">
                  <span className={u.isActive ? 'text-emerald-400' : 'text-red-400'}>
                    {u.isActive ? 'Active' : 'Disabled'}
                  </span>
                </td>
                <td className="px-4 py-2.5">
                  <button
                    type="button"
                    onClick={() => handleToggleActive(u)}
                    className="text-sky-400 hover:text-sky-300 cursor-pointer"
                  >
                    {u.isActive ? 'Disable' : 'Enable'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Audit Log */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
        <div className="px-4 py-3 border-b border-slate-800 flex items-center gap-2 text-sm font-semibold text-slate-200">
          <Shield className="w-4 h-4 text-amber-400" />
          Recent Audit Logs (Logins &amp; Location Access)
        </div>
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="px-4 py-2.5">Timestamp (Local)</th>
              <th className="px-4 py-2.5">User</th>
              <th className="px-4 py-2.5">Role</th>
              <th className="px-4 py-2.5">Action</th>
              <th className="px-4 py-2.5">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {logs.map((log) => (
              <tr key={log.id}>
                <td className="px-4 py-2 text-slate-400">{formatLocalTime(log.created_at)}</td>
                <td className="px-4 py-2 text-slate-200">{log.user_email || '—'}</td>
                <td className="px-4 py-2 uppercase text-slate-400">{log.role || '—'}</td>
                <td className="px-4 py-2 font-mono text-sky-300">{log.action}</td>
                <td className="px-4 py-2 text-slate-300">{log.details}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
