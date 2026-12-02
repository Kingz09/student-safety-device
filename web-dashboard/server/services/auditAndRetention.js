/**
 * Audit log and location retention helper services.
 */
function writeAuditLog(db, entry) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO audit_logs (
      user_id, user_email, role, action, resource_type, resource_id, ip_address, details, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    entry.userId ?? null,
    entry.userEmail ?? '',
    entry.role ?? '',
    entry.action,
    entry.resourceType ?? '',
    entry.resourceId != null ? String(entry.resourceId) : '',
    entry.ipAddress ?? '',
    entry.details ?? '',
    now
  );
}

function getRetentionDays(db, fallbackDays = 30) {
  const row = db
    .prepare(`SELECT value FROM settings WHERE key = 'location_retention_days'`)
    .get();
  if (!row) return fallbackDays;
  const parsed = Number.parseInt(row.value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallbackDays;
}

function setRetentionDays(db, days) {
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at)
     VALUES ('location_retention_days', ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  ).run(String(days), now);
}

/**
 * Deletes location_history records older than the configured retention period.
 * Also purges expired user sessions.
 */
function purgeExpiredRecords(db, nowMs = Date.now(), fallbackDays = 30) {
  const retentionDays = getRetentionDays(db, fallbackDays);
  const cutoffIso = new Date(nowMs - retentionDays * 24 * 60 * 60 * 1000).toISOString();
  const nowIso = new Date(nowMs).toISOString();

  const locResult = db
    .prepare(`DELETE FROM location_history WHERE recorded_at < ?`)
    .run(cutoffIso);
  const sessResult = db
    .prepare(`DELETE FROM sessions WHERE expires_at < ?`)
    .run(nowIso);

  return {
    retentionDays,
    cutoffIso,
    deletedLocationRows: locResult.changes,
    deletedSessions: sessResult.changes,
  };
}

/**
 * Compute whether a device is online based on its last heartbeat timestamp and threshold.
 */
function computeDeviceStatus(device, activeAlertStatus, nowMs = Date.now(), offlineThresholdMs = 300000) {
  const lastHbMs = device.last_heartbeat_at ? Date.parse(device.last_heartbeat_at) : NaN;
  const isOnline = Number.isFinite(lastHbMs) && nowMs - lastHbMs <= offlineThresholdMs;

  if (activeAlertStatus === 'ACTIVE') return { isOnline, mapState: 'alert_active' };
  if (activeAlertStatus === 'ACKNOWLEDGED') return { isOnline, mapState: 'alert_acknowledged' };
  if (!isOnline) return { isOnline: false, mapState: 'offline' };
  return { isOnline: true, mapState: 'normal' };
}

module.exports = {
  writeAuditLog,
  getRetentionDays,
  setRetentionDays,
  purgeExpiredRecords,
  computeDeviceStatus,
};
