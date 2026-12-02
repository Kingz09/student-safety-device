import React, { useEffect, useState } from 'react';
import { Download, Filter, ExternalLink } from 'lucide-react';
import { apiFetch, formatLocalTime, formatDurationSec } from '../utils/api';

export function AlertHistoryView({ students, devices, onInspectAlert }) {
  const [alerts, setAlerts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [filters, setFilters] = useState({
    from: '',
    to: '',
    studentId: '',
    deviceId: '',
    status: '',
  });

  function buildQueryString(f) {
    const params = new URLSearchParams();
    if (f.from) params.set('from', new Date(`${f.from}T00:00:00`).toISOString());
    if (f.to) params.set('to', new Date(`${f.to}T23:59:59.999`).toISOString());
    if (f.studentId) params.set('studentId', f.studentId);
    if (f.deviceId) params.set('deviceId', f.deviceId);
    if (f.status) params.set('status', f.status);
    return params.toString();
  }

  async function loadAlerts(activeFilters = filters) {
    setLoading(true);
    setError('');
    try {
      const qs = buildQueryString(activeFilters);
      const data = await apiFetch(`/api/alerts${qs ? `?${qs}` : ''}`);
      setAlerts(data.alerts || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAlerts();
  }, []);

  function handleFilterSubmit(e) {
    e.preventDefault();
    loadAlerts(filters);
  }

  const exportUrl = (() => {
    const qs = buildQueryString(filters);
    return `/api/alerts/export.csv${qs ? `?${qs}` : ''}`;
  })();

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-100">Alert History</h2>
          <p className="text-xs text-slate-400">
            Filter historical panic alerts and response times, or export the exact view to CSV.
          </p>
        </div>
        <a
          href={exportUrl}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
        >
          <Download className="w-4 h-4" />
          Export CSV
        </a>
      </div>

      <form
        onSubmit={handleFilterSubmit}
        className="bg-slate-900 border border-slate-800 rounded-xl p-4 grid gap-3 sm:grid-cols-6 items-end"
      >
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">From Date</label>
          <input
            type="date"
            value={filters.from}
            onChange={(e) => setFilters((p) => ({ ...p, from: e.target.value }))}
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
          />
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">To Date</label>
          <input
            type="date"
            value={filters.to}
            onChange={(e) => setFilters((p) => ({ ...p, to: e.target.value }))}
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
          />
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Student</label>
          <select
            value={filters.studentId}
            onChange={(e) => setFilters((p) => ({ ...p, studentId: e.target.value }))}
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">All Students</option>
            {students.map((s) => (
              <option key={s.id} value={s.id}>
                {s.fullName}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Device</label>
          <select
            value={filters.deviceId}
            onChange={(e) => setFilters((p) => ({ ...p, deviceId: e.target.value }))}
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">All Devices</option>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.id}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[11px] text-slate-400 mb-1">Status</label>
          <select
            value={filters.status}
            onChange={(e) => setFilters((p) => ({ ...p, status: e.target.value }))}
            className="w-full bg-slate-950 border border-slate-700 rounded-lg px-2.5 py-1.5 text-xs text-slate-100"
          >
            <option value="">All Statuses</option>
            <option value="ACTIVE">ACTIVE</option>
            <option value="ACKNOWLEDGED">ACKNOWLEDGED</option>
            <option value="RESOLVED">RESOLVED</option>
            <option value="FALSE_ALARM">FALSE ALARM</option>
            <option value="CANCELLED">CANCELLED</option>
          </select>
        </div>
        <button
          type="submit"
          className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 text-xs font-semibold text-white cursor-pointer"
        >
          <Filter className="w-3.5 h-3.5" />
          Apply
        </button>
      </form>

      {error && (
        <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg p-3">
          {error}
        </div>
      )}

      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="bg-slate-950/70 text-slate-400 border-b border-slate-800">
            <tr>
              <th className="px-4 py-3 font-semibold">ID</th>
              <th className="px-4 py-3 font-semibold">Triggered (Local)</th>
              <th className="px-4 py-3 font-semibold">Student</th>
              <th className="px-4 py-3 font-semibold">Device</th>
              <th className="px-4 py-3 font-semibold">Status</th>
              <th className="px-4 py-3 font-semibold">Response Time</th>
              <th className="px-4 py-3 font-semibold">Handled By</th>
              <th className="px-4 py-3 font-semibold">Location</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/80">
            {loading ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                  Loading alerts...
                </td>
              </tr>
            ) : alerts.length === 0 ? (
              <tr>
                <td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                  No alerts match the selected filters.
                </td>
              </tr>
            ) : (
              alerts.map((a) => (
                <tr
                  key={a.id}
                  onClick={() => onInspectAlert(a)}
                  className="hover:bg-slate-800/40 cursor-pointer"
                >
                  <td className="px-4 py-3 font-mono text-slate-300">#{a.id}</td>
                  <td className="px-4 py-3 text-slate-200">{formatLocalTime(a.triggeredAt)}</td>
                  <td className="px-4 py-3 font-medium text-white">{a.studentName}</td>
                  <td className="px-4 py-3 font-mono text-slate-300">{a.deviceId}</td>
                  <td className="px-4 py-3">
                    <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-800 text-slate-200 border border-slate-700">
                      {a.status.replace('_', ' ')}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sky-300 font-medium">
                    {formatDurationSec(a.responseTimeSec)}
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    {a.resolvedByName || a.acknowledgedByName || '—'}
                  </td>
                  <td className="px-4 py-3">
                    {a.googleMapsUrl && (
                      <a
                        href={a.googleMapsUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="inline-flex items-center gap-1 text-sky-400 hover:text-sky-300"
                      >
                        Map <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
