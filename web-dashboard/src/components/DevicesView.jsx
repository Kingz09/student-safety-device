import React, { useState } from 'react';
import { Cpu, Battery, Signal, Navigation, Plus, KeyRound } from 'lucide-react';
import { apiFetch, formatLocalTime, formatRelativeTime, csqLabel } from '../utils/api';

export function DevicesView({ devices, students, userRole, onRefresh }) {
  const [showAdd, setShowAdd] = useState(false);
  const [newId, setNewId] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newStudentId, setNewStudentId] = useState('');
  const [error, setError] = useState('');
  const [createdToken, setCreatedToken] = useState(null);

  const isAdmin = userRole === 'admin';

  async function handleCreateDevice(e) {
    e.preventDefault();
    setError('');
    try {
      const data = await apiFetch('/api/devices', {
        method: 'POST',
        body: JSON.stringify({
          id: newId.trim(),
          label: newLabel.trim(),
          studentId: newStudentId ? Number(newStudentId) : null,
        }),
      });
      setCreatedToken({ deviceId: data.device.id, token: data.deviceToken });
      setNewId('');
      setNewLabel('');
      setNewStudentId('');
      setShowAdd(false);
      onRefresh();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleRotateToken(deviceId) {
    setError('');
    try {
      const data = await apiFetch(`/api/devices/${deviceId}`, {
        method: 'PATCH',
        body: JSON.stringify({ rotateToken: true }),
      });
      if (data.deviceToken) {
        setCreatedToken({ deviceId, token: data.deviceToken });
      }
      onRefresh();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-100">Registered Wearable Devices</h2>
          <p className="text-xs text-slate-400">
            Devices are marked offline automatically if no heartbeat is received within 5 minutes.
          </p>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={() => setShowAdd((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Provision Device
          </button>
        )}
      </div>

      {error && (
        <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg p-3">
          {error}
        </div>
      )}

      {createdToken && (
        <div className="bg-emerald-950/50 border border-emerald-500/40 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-bold text-emerald-300">
              One-Time Device API Token for {createdToken.deviceId}
            </span>
            <button
              type="button"
              onClick={() => setCreatedToken(null)}
              className="text-xs text-slate-400 hover:text-white cursor-pointer"
            >
              Dismiss
            </button>
          </div>
          <p className="text-xs text-slate-300">
            Copy this token now into the device firmware or simulator environment. It is stored as a
            SHA-256 hash and will not be shown again:
          </p>
          <div className="font-mono text-xs bg-slate-950 border border-slate-800 rounded p-2.5 text-emerald-200 select-all">
            {createdToken.token}
          </div>
        </div>
      )}

      {isAdmin && showAdd && (
        <form
          onSubmit={handleCreateDevice}
          className="bg-slate-900 border border-slate-800 rounded-xl p-4 grid gap-3 sm:grid-cols-4 items-end"
        >
          <div>
            <label className="block text-xs text-slate-300 mb-1">Device ID</label>
            <input
              type="text"
              required
              value={newId}
              onChange={(e) => setNewId(e.target.value)}
              placeholder="DEV-003"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">Label</label>
            <input
              type="text"
              value={newLabel}
              onChange={(e) => setNewLabel(e.target.value)}
              placeholder="Wristband #3"
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            />
          </div>
          <div>
            <label className="block text-xs text-slate-300 mb-1">Assign Student (optional)</label>
            <select
              value={newStudentId}
              onChange={(e) => setNewStudentId(e.target.value)}
              className="w-full bg-slate-950 border border-slate-700 rounded-lg px-3 py-2 text-xs text-slate-100"
            >
              <option value="">Unassigned</option>
              {students.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.fullName} ({s.studentCode})
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white cursor-pointer"
          >
            Create &amp; Issue Token
          </button>
        </form>
      )}

      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="px-4 py-3 font-semibold">Device</th>
              <th className="px-4 py-3 font-semibold">Student</th>
              <th className="px-4 py-3 font-semibold">Status</th>
              <th className="px-4 py-3 font-semibold">Last Heartbeat</th>
              <th className="px-4 py-3 font-semibold">Battery</th>
              <th className="px-4 py-3 font-semibold">GSM Signal (CSQ)</th>
              <th className="px-4 py-3 font-semibold">GPS Fix</th>
              <th className="px-4 py-3 font-semibold">Firmware</th>
              {isAdmin && <th className="px-4 py-3 font-semibold">Token</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {devices.map((d) => (
              <tr key={d.id} className="hover:bg-slate-800/30">
                <td className="px-4 py-3">
                  <div className="font-mono font-semibold text-slate-100 flex items-center gap-1.5">
                    <Cpu className="w-3.5 h-3.5 text-sky-400" />
                    {d.id}
                  </div>
                  {d.label && <div className="text-[11px] text-slate-400">{d.label}</div>}
                </td>
                <td className="px-4 py-3 text-slate-200">
                  {d.studentName ? (
                    <span>
                      {d.studentName}{' '}
                      <span className="text-[11px] text-slate-400">({d.studentCode})</span>
                    </span>
                  ) : (
                    <span className="text-slate-500 italic">Unassigned</span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                      d.mapState === 'alert_active'
                        ? 'bg-red-500/20 text-red-300 border border-red-500/40'
                        : d.mapState === 'alert_acknowledged'
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : d.isOnline
                        ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                        : 'bg-slate-700/40 text-slate-400 border border-slate-600/40'
                    }`}
                  >
                    {d.mapState === 'alert_active'
                      ? 'Alert Active'
                      : d.mapState === 'alert_acknowledged'
                      ? 'Alert Acked'
                      : d.isOnline
                      ? 'Online'
                      : 'Offline'}
                  </span>
                </td>
                <td className="px-4 py-3 text-slate-300">
                  <div>{formatRelativeTime(d.lastHeartbeatAt)}</div>
                  <div className="text-[10px] text-slate-500">{formatLocalTime(d.lastHeartbeatAt)}</div>
                </td>
                <td className="px-4 py-3">
                  {d.batteryPct !== null && d.batteryPct !== undefined ? (
                    <span
                      className={`inline-flex items-center gap-1 font-medium ${
                        d.batteryPct <= 20 ? 'text-red-400' : 'text-slate-200'
                      }`}
                    >
                      <Battery className="w-3.5 h-3.5" />
                      {d.batteryPct}%
                    </span>
                  ) : (
                    <span className="text-slate-500">—</span>
                  )}
                </td>
                <td className="px-4 py-3 text-slate-300">
                  <span className="inline-flex items-center gap-1">
                    <Signal className="w-3.5 h-3.5 text-slate-400" />
                    {csqLabel(d.csq)}
                  </span>
                </td>
                <td className="px-4 py-3">
                  {d.gpsFix === null ? (
                    <span className="text-slate-500">—</span>
                  ) : d.gpsFix ? (
                    <span className="inline-flex items-center gap-1 text-emerald-400">
                      <Navigation className="w-3.5 h-3.5" /> Fixed
                    </span>
                  ) : (
                    <span className="text-amber-400">No Fix</span>
                  )}
                </td>
                <td className="px-4 py-3 font-mono text-slate-300">{d.firmwareVersion || '—'}</td>
                {isAdmin && (
                  <td className="px-4 py-3">
                    <button
                      type="button"
                      onClick={() => handleRotateToken(d.id)}
                      className="inline-flex items-center gap-1 text-[11px] text-sky-400 hover:text-sky-300 cursor-pointer"
                    >
                      <KeyRound className="w-3 h-3" /> Rotate
                    </button>
                  </td>
                )}
              </tr>
            ))}
            {devices.length === 0 && (
              <tr>
                <td colSpan={isAdmin ? 9 : 8} className="px-4 py-8 text-center text-slate-500">
                  No devices available.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
