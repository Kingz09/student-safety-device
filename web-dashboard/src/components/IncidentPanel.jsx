import React, { useEffect, useState } from 'react';
import {
  X,
  MapPin,
  ExternalLink,
  MessageSquare,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Send,
  History,
} from 'lucide-react';
import { apiFetch, formatLocalTime, formatDurationSec } from '../utils/api';

const STATUS_BADGES = {
  ACTIVE: 'bg-red-500/20 text-red-300 border-red-500/40',
  ACKNOWLEDGED: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  RESOLVED: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  FALSE_ALARM: 'bg-slate-600/30 text-slate-300 border-slate-500/40',
  CANCELLED: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
};

const SMS_BADGES = {
  sent: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
  failed: 'bg-red-500/15 text-red-300 border-red-500/30',
  retrying: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
};

export function IncidentPanel({
  alertId,
  userRole,
  onClose,
  onTrailLoaded,
  onUpdated,
}) {
  const [detail, setDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [noteText, setNoteText] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const canManageIncident = userRole === 'admin' || userRole === 'security';

  async function loadDetail() {
    if (!alertId) return;
    setLoading(true);
    setError('');
    try {
      const data = await apiFetch(`/api/alerts/${alertId}`);
      setDetail(data);
      onTrailLoaded?.(data.positionHistory || []);
    } catch (err) {
      setError(err.message || 'Failed to load incident details');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDetail();
    return () => onTrailLoaded?.([]);
  }, [alertId]);

  async function handleStatusChange(nextStatus) {
    setSubmitting(true);
    setError('');
    try {
      await apiFetch(`/api/alerts/${alertId}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          note: noteText.trim() || undefined,
        }),
      });
      setNoteText('');
      await loadDetail();
      onUpdated?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAddNote(e) {
    e.preventDefault();
    if (!noteText.trim()) return;
    setSubmitting(true);
    setError('');
    try {
      await apiFetch(`/api/alerts/${alertId}/notes`, {
        method: 'POST',
        body: JSON.stringify({ note: noteText.trim() }),
      });
      setNoteText('');
      await loadDetail();
      onUpdated?.();
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  if (!alertId) return null;

  const alert = detail?.alert;

  return (
    <div className="bg-slate-900 border border-slate-800 rounded-xl flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800 bg-slate-900/90">
        <div>
          <h3 className="text-sm font-bold text-slate-100">Incident #{alertId}</h3>
          <p className="text-[11px] text-slate-400">Emergency Response &amp; Telemetry</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close incident panel"
          className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {loading && <div className="text-xs text-slate-400">Loading incident details...</div>}
        {error && (
          <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg p-2.5">
            {error}
          </div>
        )}

        {alert && (
          <>
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-base font-bold text-white">{alert.studentName}</div>
                <div className="text-xs text-slate-400">
                  Device: <span className="font-mono text-slate-200">{alert.deviceId}</span>
                  {alert.studentCode ? ` · ${alert.studentCode}` : ''}
                </div>
              </div>
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border ${
                  STATUS_BADGES[alert.status] || STATUS_BADGES.ACTIVE
                }`}
              >
                {alert.status.replace('_', ' ')}
              </span>
            </div>

            <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-3 space-y-2 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5" /> Triggered
                </span>
                <span className="text-slate-200 font-medium">{formatLocalTime(alert.triggeredAt)}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400 flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5" /> Coordinates
                </span>
                <span className="font-mono text-slate-200">
                  {alert.latitude.toFixed(6)}, {alert.longitude.toFixed(6)}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-400">GPS Fix</span>
                <span className={alert.gpsFix ? 'text-emerald-400' : 'text-amber-400'}>
                  {alert.gpsFix ? 'Active 3D Fix' : 'Unfixed / Last Known'}
                </span>
              </div>
              {alert.responseTimeSec !== null && alert.responseTimeSec !== undefined && (
                <div className="flex items-center justify-between">
                  <span className="text-slate-400">Response Time</span>
                  <span className="text-sky-300 font-medium">
                    {formatDurationSec(alert.responseTimeSec)}
                  </span>
                </div>
              )}
              {alert.googleMapsUrl && (
                <a
                  href={alert.googleMapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-1 inline-flex items-center gap-1.5 text-sky-400 hover:text-sky-300 font-medium"
                >
                  Open in Google Maps <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>

            {/* Workflow Actions */}
            {canManageIncident && !['RESOLVED', 'FALSE_ALARM', 'CANCELLED'].includes(alert.status) && (
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-300">Response Actions</div>
                <div className="flex flex-wrap gap-2">
                  {alert.status === 'ACTIVE' && (
                    <button
                      type="button"
                      disabled={submitting}
                      onClick={() => handleStatusChange('ACKNOWLEDGED')}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 font-semibold text-xs cursor-pointer disabled:opacity-50"
                    >
                      <AlertTriangle className="w-3.5 h-3.5" />
                      Acknowledge
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleStatusChange('RESOLVED')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs cursor-pointer disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    Resolve
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => handleStatusChange('FALSE_ALARM')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-700 hover:bg-slate-600 text-slate-100 font-semibold text-xs cursor-pointer disabled:opacity-50"
                  >
                    False Alarm
                  </button>
                </div>
              </div>
            )}

            {/* SMS Delivery Results */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <Send className="w-3.5 h-3.5 text-sky-400" />
                SMS Contact Delivery ({detail.deliveries.length})
              </div>
              {detail.deliveries.length === 0 ? (
                <div className="text-xs text-slate-500 italic">No SMS delivery records reported.</div>
              ) : (
                <div className="space-y-1.5">
                  {detail.deliveries.map((dl) => (
                    <div
                      key={dl.id}
                      className="flex items-center justify-between bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2 text-xs"
                    >
                      <div>
                        <div className="font-medium text-slate-200">{dl.contactName}</div>
                        <div className="font-mono text-[11px] text-slate-400">{dl.phoneMasked}</div>
                      </div>
                      <div className="text-right">
                        <span
                          className={`inline-block px-2 py-0.5 rounded border text-[10px] font-semibold uppercase ${
                            SMS_BADGES[dl.status] || SMS_BADGES.retrying
                          }`}
                        >
                          {dl.status}
                        </span>
                        <div className="text-[10px] text-slate-400 mt-0.5">
                          Retries: {dl.retryCount}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 15-Minute Position History */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-sky-400" />
                Position History (Last 15 Min · {detail.positionHistory.length} pts)
              </div>
              {detail.positionHistory.length === 0 ? (
                <div className="text-xs text-slate-500 italic">No recent position points recorded.</div>
              ) : (
                <div className="max-h-36 overflow-y-auto space-y-1 pr-1">
                  {detail.positionHistory.map((pt) => (
                    <div
                      key={pt.id}
                      className="flex items-center justify-between text-[11px] bg-slate-950/50 border border-slate-800/70 rounded px-2.5 py-1.5"
                    >
                      <span className="text-slate-300">{formatLocalTime(pt.recordedAt)}</span>
                      <span className="font-mono text-slate-400">
                        {pt.latitude.toFixed(5)}, {pt.longitude.toFixed(5)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Staff Notes & Audit Trail */}
            <div className="space-y-2">
              <div className="text-xs font-semibold text-slate-300 flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-sky-400" />
                Incident Timeline &amp; Notes
              </div>

              {canManageIncident && (
                <form onSubmit={handleAddNote} className="flex gap-2">
                  <input
                    type="text"
                    value={noteText}
                    onChange={(e) => setNoteText(e.target.value)}
                    placeholder="Add response note..."
                    className="flex-1 bg-slate-950 border border-slate-700 rounded-lg px-3 py-1.5 text-xs text-slate-100 placeholder-slate-500 focus:outline-none focus:border-sky-500"
                  />
                  <button
                    type="submit"
                    disabled={submitting || !noteText.trim()}
                    className="px-3 py-1.5 rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 text-xs font-semibold text-white cursor-pointer"
                  >
                    Add
                  </button>
                </form>
              )}

              <div className="space-y-2">
                {detail.events.map((ev) => (
                  <div
                    key={ev.id}
                    className="bg-slate-950/50 border border-slate-800 rounded-lg p-2.5 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-slate-200">
                        {ev.actorName} · {ev.eventType.replace('_', ' ')}
                        {ev.toStatus && ev.fromStatus ? ` (${ev.fromStatus} → ${ev.toStatus})` : ''}
                      </span>
                      <span className="text-slate-400">{formatLocalTime(ev.createdAt)}</span>
                    </div>
                    {ev.note && <p className="text-slate-300 text-xs">{ev.note}</p>}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
