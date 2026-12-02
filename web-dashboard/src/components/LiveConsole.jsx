import React, { useState } from 'react';
import { Bell, Volume2, VolumeX, Radio, AlertOctagon, Clock } from 'lucide-react';
import { MapView } from './MapView';
import { IncidentPanel } from './IncidentPanel';
import { formatLocalTime, formatRelativeTime } from '../utils/api';
import { alertNotifier } from '../utils/alertAudio';

export function LiveConsole({
  devices,
  activeAlerts,
  userRole,
  selectedAlertId,
  onSelectAlert,
  onRefresh,
}) {
  const [focusTarget, setFocusTarget] = useState(null);
  const [incidentTrail, setIncidentTrail] = useState([]);
  const [muted, setMuted] = useState(false);
  const [notifPerm, setNotifPerm] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );

  function handleSelectAlert(alert) {
    alertNotifier.unlockAudio();
    onSelectAlert(alert.id);
    setFocusTarget({ lat: alert.latitude, lng: alert.longitude, ts: Date.now() });
  }

  function handleSelectDevice(dev) {
    alertNotifier.unlockAudio();
    const matchingAlert = activeAlerts.find((a) => a.deviceId === dev.id);
    if (matchingAlert) {
      onSelectAlert(matchingAlert.id);
    }
    if (typeof dev.lastLat === 'number' && typeof dev.lastLng === 'number') {
      setFocusTarget({ lat: dev.lastLat, lng: dev.lastLng, ts: Date.now() });
    }
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    alertNotifier.setMuted(next);
    if (!next) {
      alertNotifier.unlockAudio();
      alertNotifier.syncActiveAlerts(activeAlerts);
    }
  }

  async function enableNotifications() {
    alertNotifier.unlockAudio();
    const perm = await alertNotifier.requestNotificationPermission();
    setNotifPerm(perm);
  }

  const unackedCount = activeAlerts.filter((a) => a.status === 'ACTIVE').length;

  return (
    <div className="flex flex-col lg:flex-row gap-4 h-[calc(100vh-8.5rem)] min-h-[540px]">
      {/* Map Region */}
      <div className="flex-1 flex flex-col gap-3 min-h-[380px]">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900 border border-slate-800 rounded-xl px-4 py-2.5">
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-400">
              <Radio className="w-3.5 h-3.5 animate-pulse" />
              Live SSE Connected
            </span>
            <span className="text-xs text-slate-400">
              {devices.length} device{devices.length === 1 ? '' : 's'} ·{' '}
              <span className={unackedCount > 0 ? 'text-red-400 font-semibold' : 'text-slate-300'}>
                {unackedCount} unacknowledged
              </span>
            </span>
          </div>

          <div className="flex items-center gap-2">
            {notifPerm !== 'granted' && notifPerm !== 'unsupported' && (
              <button
                type="button"
                onClick={enableNotifications}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-sky-600/20 border border-sky-500/40 text-sky-300 hover:bg-sky-600/30 text-xs cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" />
                Enable Browser Alerts
              </button>
            )}
            <button
              type="button"
              onClick={toggleMute}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs cursor-pointer ${
                muted
                  ? 'bg-slate-800 border-slate-700 text-slate-400'
                  : 'bg-slate-800/80 border-slate-700 text-slate-200 hover:bg-slate-700'
              }`}
            >
              {muted ? <VolumeX className="w-3.5 h-3.5" /> : <Volume2 className="w-3.5 h-3.5" />}
              {muted ? 'Alarm Muted' : 'Alarm Sound On'}
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0">
          <MapView
            devices={devices}
            focusTarget={focusTarget}
            incidentTrail={incidentTrail}
            onSelectDevice={handleSelectDevice}
          />
        </div>
      </div>

      {/* Right Side Panel: Active Alerts OR Incident Drawer */}
      <div className="w-full lg:w-96 flex flex-col gap-4 h-full min-h-[340px]">
        {selectedAlertId ? (
          <IncidentPanel
            alertId={selectedAlertId}
            userRole={userRole}
            onClose={() => {
              onSelectAlert(null);
              setIncidentTrail([]);
            }}
            onTrailLoaded={setIncidentTrail}
            onUpdated={onRefresh}
          />
        ) : (
          <div className="bg-slate-900 border border-slate-800 rounded-xl flex flex-col h-full overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <AlertOctagon
                  className={`w-4 h-4 ${unackedCount > 0 ? 'text-red-400 animate-pulse' : 'text-slate-400'}`}
                />
                <h2 className="text-sm font-bold text-slate-100">Active Alerts</h2>
              </div>
              <span className="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-300">
                {activeAlerts.length}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
              {activeAlerts.length === 0 ? (
                <div className="text-center py-12 px-4">
                  <p className="text-sm font-medium text-slate-300">No active panic alerts</p>
                  <p className="text-xs text-slate-500 mt-1">
                    New alerts from student wearables will appear here automatically.
                  </p>
                </div>
              ) : (
                activeAlerts.map((alert) => {
                  const isUnacked = alert.status === 'ACTIVE';
                  return (
                    <button
                      key={alert.id}
                      type="button"
                      onClick={() => handleSelectAlert(alert)}
                      className={`w-full text-left rounded-xl p-3.5 border transition cursor-pointer ${
                        isUnacked
                          ? 'bg-red-950/40 border-red-500/50 hover:border-red-400'
                          : 'bg-amber-950/25 border-amber-500/40 hover:border-amber-400'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-sm font-bold text-white">{alert.studentName}</div>
                          <div className="text-[11px] font-mono text-slate-400">{alert.deviceId}</div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            isUnacked
                              ? 'bg-red-500 text-white'
                              : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                          }`}
                        >
                          {alert.status}
                        </span>
                      </div>

                      <div className="mt-2.5 flex items-center justify-between text-[11px] text-slate-300">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3 text-slate-400" />
                          {formatRelativeTime(alert.triggeredAt)}
                        </span>
                        <span className="text-slate-400">{formatLocalTime(alert.triggeredAt)}</span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
