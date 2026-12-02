const express = require('express');
const { authenticateUser, requireRole, getClientIp } = require('../middleware/auth');
const { updateAlertStatusSchema, addAlertNoteSchema } = require('../validators');
const { writeAuditLog, computeDeviceStatus } = require('../services/auditAndRetention');

const VALID_TRANSITIONS = {
  ACTIVE: ['ACKNOWLEDGED', 'RESOLVED', 'FALSE_ALARM'],
  ACKNOWLEDGED: ['RESOLVED', 'FALSE_ALARM'],
  RESOLVED: [],
  FALSE_ALARM: [],
  CANCELLED: [],
};

function canAccessStudent(user, studentId) {
  if (user.role !== 'parent') return true;
  if (!studentId || !user.allowedStudentIds) return false;
  return user.allowedStudentIds.has(studentId);
}

function escapeCsvCell(value) {
  const str = value == null ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function buildGoogleMapsUrl(lat, lng) {
  if (typeof lat !== 'number' || typeof lng !== 'number') return null;
  return `https://www.google.com/maps?q=${lat.toFixed(6)},${lng.toFixed(6)}`;
}

function createConsoleRouter(db, sseHub, config) {
  const router = express.Router();

  router.use(authenticateUser(db));

  /**
   * Real-time Server-Sent Events stream scoped by user role/children.
   */
  router.get('/stream', (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    const client = {
      res,
      userId: req.user.id,
      role: req.user.role,
      allowedStudentIds: req.user.allowedStudentIds,
    };
    sseHub.addClient(client);
    res.write(`event: connected\ndata: ${JSON.stringify({ serverTimeUtc: new Date().toISOString() })}\n\n`);

    req.on('close', () => {
      client.cleanup?.();
    });
  });

  /**
   * Live console overview: devices with computed map state + active/acknowledged alerts.
   */
  router.get('/console', (req, res) => {
    const nowMs = Date.now();
    const allDevices = db
      .prepare(
        `SELECT d.*, s.full_name AS student_name, s.student_code, s.grade
         FROM devices d
         LEFT JOIN students s ON s.id = d.student_id
         ORDER BY d.id ASC`
      )
      .all();

    const visibleDevices = allDevices.filter((d) =>
      req.user.role === 'parent' ? canAccessStudent(req.user, d.student_id) : true
    );

    const openAlertsRows = db
      .prepare(
        `SELECT a.*, s.full_name AS student_name, s.student_code, d.label AS device_label,
                u_ack.name AS acknowledged_by_name, u_res.name AS resolved_by_name
         FROM alerts a
         LEFT JOIN students s ON s.id = a.student_id
         LEFT JOIN devices d ON d.id = a.device_id
         LEFT JOIN users u_ack ON u_ack.id = a.acknowledged_by
         LEFT JOIN users u_res ON u_res.id = a.resolved_by
         WHERE a.status IN ('ACTIVE', 'ACKNOWLEDGED')
         ORDER BY CASE WHEN a.status = 'ACTIVE' THEN 0 ELSE 1 END, a.triggered_at DESC`
      )
      .all();

    const visibleAlerts = openAlertsRows.filter((a) => canAccessStudent(req.user, a.student_id));

    const openStatusByDevice = new Map();
    for (const a of visibleAlerts) {
      if (!openStatusByDevice.has(a.device_id)) {
        openStatusByDevice.set(a.device_id, a.status);
      }
    }

    const devices = visibleDevices.map((d) => {
      const { isOnline, mapState } = computeDeviceStatus(
        d,
        openStatusByDevice.get(d.id) || null,
        nowMs,
        config.offlineThresholdMs
      );
      return {
        id: d.id,
        label: d.label,
        studentId: d.student_id,
        studentName: d.student_name || null,
        studentCode: d.student_code || null,
        grade: d.grade || null,
        batteryPct: d.battery_pct,
        csq: d.csq,
        gpsFix: d.gps_fix === null ? null : Boolean(d.gps_fix),
        firmwareVersion: d.firmware_version,
        lastHeartbeatAt: d.last_heartbeat_at,
        lastLat: d.last_lat,
        lastLng: d.last_lng,
        lastLocationAt: d.last_location_at,
        googleMapsUrl: buildGoogleMapsUrl(d.last_lat, d.last_lng),
        isOnline,
        mapState,
      };
    });

    const deliveryStmt = db.prepare(
      `SELECT id, contact_name, phone_masked, status, retry_count, updated_at
       FROM alert_sms_deliveries WHERE alert_id = ? ORDER BY id ASC`
    );

    const activeAlerts = visibleAlerts.map((a) => ({
      id: a.id,
      deviceId: a.device_id,
      deviceLabel: a.device_label || a.device_id,
      studentId: a.student_id,
      studentName: a.student_name || 'Unassigned Device',
      studentCode: a.student_code || null,
      status: a.status,
      triggeredAt: a.triggered_at,
      latitude: a.latitude,
      longitude: a.longitude,
      gpsFix: Boolean(a.gps_fix),
      googleMapsUrl: buildGoogleMapsUrl(a.latitude, a.longitude),
      acknowledgedAt: a.acknowledged_at,
      acknowledgedByName: a.acknowledged_by_name || null,
      responseTimeSec: a.response_time_sec,
      deliveries: deliveryStmt.all(a.id).map((dl) => ({
        id: dl.id,
        contactName: dl.contact_name,
        phoneMasked: dl.phone_masked,
        status: dl.status,
        retryCount: dl.retry_count,
        updatedAt: dl.updated_at,
      })),
    }));

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'VIEW_LIVE_LOCATIONS',
      resourceType: 'console',
      ipAddress: getClientIp(req),
      details: `Viewed ${devices.length} device(s) and ${activeAlerts.length} open alert(s)`,
    });

    res.json({
      serverTimeUtc: new Date(nowMs).toISOString(),
      offlineThresholdSeconds: Math.round(config.offlineThresholdMs / 1000),
      devices,
      activeAlerts,
    });
  });

  /**
   * Devices list screen.
   */
  router.get('/devices', (req, res) => {
    const nowMs = Date.now();
    const rows = db
      .prepare(
        `SELECT d.*, s.full_name AS student_name, s.student_code
         FROM devices d
         LEFT JOIN students s ON s.id = d.student_id
         ORDER BY d.id ASC`
      )
      .all();

    const openAlerts = db
      .prepare(`SELECT device_id, status FROM alerts WHERE status IN ('ACTIVE', 'ACKNOWLEDGED')`)
      .all();
    const openMap = new Map();
    for (const a of openAlerts) {
      if (!openMap.has(a.device_id) || a.status === 'ACTIVE') {
        openMap.set(a.device_id, a.status);
      }
    }

    const filtered = rows.filter((d) =>
      req.user.role === 'parent' ? canAccessStudent(req.user, d.student_id) : true
    );

    const devices = filtered.map((d) => {
      const { isOnline, mapState } = computeDeviceStatus(
        d,
        openMap.get(d.id) || null,
        nowMs,
        config.offlineThresholdMs
      );
      return {
        id: d.id,
        label: d.label,
        studentId: d.student_id,
        studentName: d.student_name || null,
        studentCode: d.student_code || null,
        tokenPrefix: req.user.role === 'admin' ? d.token_prefix : undefined,
        batteryPct: d.battery_pct,
        csq: d.csq,
        gpsFix: d.gps_fix === null ? null : Boolean(d.gps_fix),
        firmwareVersion: d.firmware_version,
        lastHeartbeatAt: d.last_heartbeat_at,
        lastLocationAt: d.last_location_at,
        isOnline,
        mapState,
      };
    });

    res.json({
      serverTimeUtc: new Date(nowMs).toISOString(),
      offlineThresholdSeconds: Math.round(config.offlineThresholdMs / 1000),
      devices,
    });
  });

  /**
   * Shared alert history query helper.
   */
  function queryAlerts(req) {
    const { from, to, studentId, deviceId, status } = req.query;
    const clauses = [];
    const params = [];

    if (from && !Number.isNaN(Date.parse(from))) {
      clauses.push(`a.triggered_at >= ?`);
      params.push(new Date(from).toISOString());
    }
    if (to && !Number.isNaN(Date.parse(to))) {
      clauses.push(`a.triggered_at <= ?`);
      params.push(new Date(to).toISOString());
    }
    if (studentId && /^\d+$/.test(String(studentId))) {
      clauses.push(`a.student_id = ?`);
      params.push(Number.parseInt(studentId, 10));
    }
    if (deviceId) {
      clauses.push(`a.device_id = ?`);
      params.push(String(deviceId));
    }
    if (status && ['ACTIVE', 'ACKNOWLEDGED', 'RESOLVED', 'FALSE_ALARM', 'CANCELLED'].includes(status)) {
      clauses.push(`a.status = ?`);
      params.push(status);
    }

    if (req.user.role === 'parent') {
      const ids = Array.from(req.user.allowedStudentIds || []);
      if (ids.length === 0) {
        return [];
      }
      clauses.push(`a.student_id IN (${ids.map(() => '?').join(',')})`);
      params.push(...ids);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';

    const rows = db
      .prepare(
        `SELECT a.*, s.full_name AS student_name, s.student_code, d.label AS device_label,
                u_ack.name AS acknowledged_by_name, u_res.name AS resolved_by_name
         FROM alerts a
         LEFT JOIN students s ON s.id = a.student_id
         LEFT JOIN devices d ON d.id = a.device_id
         LEFT JOIN users u_ack ON u_ack.id = a.acknowledged_by
         LEFT JOIN users u_res ON u_res.id = a.resolved_by
         ${whereSql}
         ORDER BY a.triggered_at DESC
         LIMIT 500`
      )
      .all(...params);

    return rows.map((a) => ({
      id: a.id,
      deviceId: a.device_id,
      deviceLabel: a.device_label || a.device_id,
      studentId: a.student_id,
      studentName: a.student_name || 'Unassigned Device',
      studentCode: a.student_code || null,
      status: a.status,
      triggeredAt: a.triggered_at,
      latitude: a.latitude,
      longitude: a.longitude,
      gpsFix: Boolean(a.gps_fix),
      googleMapsUrl: buildGoogleMapsUrl(a.latitude, a.longitude),
      acknowledgedAt: a.acknowledged_at,
      acknowledgedByName: a.acknowledged_by_name || null,
      resolvedAt: a.resolved_at,
      resolvedByName: a.resolved_by_name || null,
      cancelledAt: a.cancelled_at,
      responseTimeSec: a.response_time_sec,
    }));
  }

  router.get('/alerts', (req, res) => {
    const alerts = queryAlerts(req);
    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'VIEW_ALERT_HISTORY',
      resourceType: 'alert',
      ipAddress: getClientIp(req),
      details: `Queried ${alerts.length} alert record(s)`,
    });
    res.json({ alerts });
  });

  router.get('/alerts/export.csv', (req, res) => {
    const alerts = queryAlerts(req);
    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'EXPORT_ALERTS_CSV',
      resourceType: 'alert',
      ipAddress: getClientIp(req),
      details: `Exported ${alerts.length} alert record(s) to CSV`,
    });

    const headers = [
      'Alert ID',
      'Status',
      'Student Name',
      'Student Code',
      'Device ID',
      'Triggered At (UTC)',
      'Acknowledged At (UTC)',
      'Response Time (sec)',
      'Resolved At (UTC)',
      'Cancelled At (UTC)',
      'Latitude',
      'Longitude',
      'GPS Fix',
      'Google Maps Link',
    ];

    const lines = [headers.map(escapeCsvCell).join(',')];
    for (const a of alerts) {
      lines.push(
        [
          a.id,
          a.status,
          a.studentName,
          a.studentCode || '',
          a.deviceId,
          a.triggeredAt,
          a.acknowledgedAt || '',
          a.responseTimeSec ?? '',
          a.resolvedAt || '',
          a.cancelledAt || '',
          a.latitude,
          a.longitude,
          a.gpsFix ? 'YES' : 'NO',
          a.googleMapsUrl || '',
        ]
          .map(escapeCsvCell)
          .join(',')
      );
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="alert-history.csv"');
    res.send(lines.join('\r\n'));
  });

  /**
   * Incident panel detail view: includes 15-minute position history, SMS deliveries, and timeline events.
   */
  router.get('/alerts/:id', (req, res) => {
    const alertId = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(alertId)) {
      return res.status(400).json({ error: 'Invalid alert ID' });
    }

    const alert = db
      .prepare(
        `SELECT a.*, s.full_name AS student_name, s.student_code, s.grade,
                d.label AS device_label, d.battery_pct, d.csq, d.firmware_version,
                u_ack.name AS acknowledged_by_name, u_res.name AS resolved_by_name
         FROM alerts a
         LEFT JOIN students s ON s.id = a.student_id
         LEFT JOIN devices d ON d.id = a.device_id
         LEFT JOIN users u_ack ON u_ack.id = a.acknowledged_by
         LEFT JOIN users u_res ON u_res.id = a.resolved_by
         WHERE a.id = ?`
      )
      .get(alertId);

    if (!alert) {
      return res.status(404).json({ error: 'Alert not found' });
    }

    if (!canAccessStudent(req.user, alert.student_id)) {
      return res.status(403).json({ error: 'Access denied to this student alert' });
    }

    const triggerMs = Date.parse(alert.triggered_at);
    const windowStartIso = new Date(triggerMs - 15 * 60 * 1000).toISOString();
    const windowEndIso = alert.resolved_at || alert.cancelled_at || new Date().toISOString();

    const positionHistory = db
      .prepare(
        `SELECT id, latitude, longitude, gps_fix, recorded_at
         FROM location_history
         WHERE device_id = ? AND recorded_at >= ? AND recorded_at <= ?
         ORDER BY recorded_at ASC`
      )
      .all(alert.device_id, windowStartIso, windowEndIso)
      .map((p) => ({
        id: p.id,
        latitude: p.latitude,
        longitude: p.longitude,
        gpsFix: Boolean(p.gps_fix),
        recordedAt: p.recorded_at,
      }));

    const deliveries = db
      .prepare(
        `SELECT id, contact_name, phone_masked, status, retry_count, updated_at
         FROM alert_sms_deliveries
         WHERE alert_id = ?
         ORDER BY id ASC`
      )
      .all(alert.id)
      .map((dl) => ({
        id: dl.id,
        contactName: dl.contact_name,
        phoneMasked: dl.phone_masked,
        status: dl.status,
        retryCount: dl.retry_count,
        updatedAt: dl.updated_at,
      }));

    const events = db
      .prepare(
        `SELECT id, actor_type, actor_name, event_type, from_status, to_status, note, created_at
         FROM alert_events
         WHERE alert_id = ?
         ORDER BY created_at ASC, id ASC`
      )
      .all(alert.id)
      .map((ev) => ({
        id: ev.id,
        actorType: ev.actor_type,
        actorName: ev.actor_name,
        eventType: ev.event_type,
        fromStatus: ev.from_status,
        toStatus: ev.to_status,
        note: ev.note,
        createdAt: ev.created_at,
      }));

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'VIEW_INCIDENT_LOCATION',
      resourceType: 'alert',
      resourceId: alert.id,
      ipAddress: getClientIp(req),
      details: `Viewed incident details and 15m trail (${positionHistory.length} point(s))`,
    });

    res.json({
      alert: {
        id: alert.id,
        deviceId: alert.device_id,
        deviceLabel: alert.device_label || alert.device_id,
        studentId: alert.student_id,
        studentName: alert.student_name || 'Unassigned Device',
        studentCode: alert.student_code || null,
        grade: alert.grade || null,
        status: alert.status,
        triggeredAt: alert.triggered_at,
        latitude: alert.latitude,
        longitude: alert.longitude,
        gpsFix: Boolean(alert.gps_fix),
        googleMapsUrl: buildGoogleMapsUrl(alert.latitude, alert.longitude),
        acknowledgedAt: alert.acknowledged_at,
        acknowledgedByName: alert.acknowledged_by_name || null,
        resolvedAt: alert.resolved_at,
        resolvedByName: alert.resolved_by_name || null,
        cancelledAt: alert.cancelled_at,
        responseTimeSec: alert.response_time_sec,
        batteryPct: alert.battery_pct,
        csq: alert.csq,
        firmwareVersion: alert.firmware_version,
      },
      positionHistory,
      deliveries,
      events,
    });
  });

  /**
   * Incident status transition: ACKNOWLEDGED, RESOLVED, or FALSE_ALARM.
   */
  router.patch(
    '/alerts/:id/status',
    requireRole('admin', 'security'),
    (req, res) => {
      const alertId = Number.parseInt(req.params.id, 10);
      if (!Number.isFinite(alertId)) {
        return res.status(400).json({ error: 'Invalid alert ID' });
      }

      const parsed = updateAlertStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: 'Invalid status transition payload',
          details: parsed.error.flatten(),
        });
      }

      const alert = db.prepare(`SELECT * FROM alerts WHERE id = ?`).get(alertId);
      if (!alert) {
        return res.status(404).json({ error: 'Alert not found' });
      }

      const targetStatus = parsed.data.status;
      const allowedTargets = VALID_TRANSITIONS[alert.status] || [];
      if (!allowedTargets.includes(targetStatus)) {
        return res.status(409).json({
          error: `Cannot transition alert from ${alert.status} to ${targetStatus}`,
        });
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const triggerMs = Date.parse(alert.triggered_at);
      const computedResponseSec = Math.max(0, Math.round((now.getTime() - triggerMs) / 1000));

      const tx = db.transaction(() => {
        if (targetStatus === 'ACKNOWLEDGED') {
          db.prepare(
            `UPDATE alerts
             SET status = 'ACKNOWLEDGED',
                 acknowledged_at = ?,
                 acknowledged_by = ?,
                 response_time_sec = ?,
                 updated_at = ?
             WHERE id = ?`
          ).run(nowIso, req.user.id, computedResponseSec, nowIso, alert.id);
        } else {
          const ackAt = alert.acknowledged_at || nowIso;
          const ackBy = alert.acknowledged_by || req.user.id;
          const respSec = alert.response_time_sec ?? computedResponseSec;
          db.prepare(
            `UPDATE alerts
             SET status = ?,
                 acknowledged_at = ?,
                 acknowledged_by = ?,
                 response_time_sec = ?,
                 resolved_at = ?,
                 resolved_by = ?,
                 updated_at = ?
             WHERE id = ?`
          ).run(targetStatus, ackAt, ackBy, respSec, nowIso, req.user.id, nowIso, alert.id);
        }

        db.prepare(
          `INSERT INTO alert_events (
            alert_id, actor_type, actor_user_id, actor_name, event_type, from_status, to_status, note, created_at
          ) VALUES (?, 'user', ?, ?, 'STATUS_CHANGE', ?, ?, ?, ?)`
        ).run(
          alert.id,
          req.user.id,
          req.user.name,
          alert.status,
          targetStatus,
          parsed.data.note || '',
          nowIso
        );
      });

      tx();

      writeAuditLog(db, {
        userId: req.user.id,
        userEmail: req.user.email,
        role: req.user.role,
        action: 'ALERT_STATUS_CHANGE',
        resourceType: 'alert',
        resourceId: alert.id,
        ipAddress: getClientIp(req),
        details: `${alert.status} -> ${targetStatus}`,
      });

      sseHub.broadcast(
        'alert_updated',
        {
          alertId: alert.id,
          deviceId: alert.device_id,
          studentId: alert.student_id,
          status: targetStatus,
          actorName: req.user.name,
        },
        alert.student_id
      );

      const updated = db.prepare(`SELECT * FROM alerts WHERE id = ?`).get(alert.id);
      res.json({
        ok: true,
        alert: {
          id: updated.id,
          status: updated.status,
          acknowledgedAt: updated.acknowledged_at,
          resolvedAt: updated.resolved_at,
          responseTimeSec: updated.response_time_sec,
        },
      });
    }
  );

  /**
   * Add staff note to an incident.
   */
  router.post(
    '/alerts/:id/notes',
    requireRole('admin', 'security'),
    (req, res) => {
      const alertId = Number.parseInt(req.params.id, 10);
      if (!Number.isFinite(alertId)) {
        return res.status(400).json({ error: 'Invalid alert ID' });
      }

      const parsed = addAlertNoteSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: 'Invalid note payload',
          details: parsed.error.flatten(),
        });
      }

      const alert = db.prepare(`SELECT * FROM alerts WHERE id = ?`).get(alertId);
      if (!alert) {
        return res.status(404).json({ error: 'Alert not found' });
      }

      const nowIso = new Date().toISOString();
      const insert = db
        .prepare(
          `INSERT INTO alert_events (
            alert_id, actor_type, actor_user_id, actor_name, event_type, from_status, to_status, note, created_at
          ) VALUES (?, 'user', ?, ?, 'NOTE', ?, ?, ?, ?)`
        )
        .run(
          alert.id,
          req.user.id,
          req.user.name,
          alert.status,
          alert.status,
          parsed.data.note,
          nowIso
        );

      writeAuditLog(db, {
        userId: req.user.id,
        userEmail: req.user.email,
        role: req.user.role,
        action: 'ALERT_NOTE_ADDED',
        resourceType: 'alert',
        resourceId: alert.id,
        ipAddress: getClientIp(req),
        details: 'Staff added incident note',
      });

      sseHub.broadcast(
        'alert_updated',
        {
          alertId: alert.id,
          deviceId: alert.device_id,
          studentId: alert.student_id,
          status: alert.status,
        },
        alert.student_id
      );

      res.status(201).json({
        ok: true,
        event: {
          id: Number(insert.lastInsertRowid),
          actorType: 'user',
          actorName: req.user.name,
          eventType: 'NOTE',
          note: parsed.data.note,
          createdAt: nowIso,
        },
      });
    }
  );

  return router;
}

module.exports = { createConsoleRouter };
