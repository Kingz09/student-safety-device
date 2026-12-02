const express = require('express');
const { authenticateDevice } = require('../middleware/auth');
const {
  heartbeatSchema,
  triggerAlertSchema,
  cancelAlertSchema,
} = require('../validators');
const { maskPhone } = require('../utils/crypto');
const { computeDeviceStatus } = require('../services/auditAndRetention');

function createDeviceApiRouter(db, rateLimiter, sseHub, config) {
  const router = express.Router();

  router.post(
    '/devices/:id/heartbeat',
    authenticateDevice(db, rateLimiter),
    (req, res) => {
      const parsed = heartbeatSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: 'Invalid heartbeat payload',
          details: parsed.error.flatten(),
        });
      }

      const data = parsed.data;
      const nowIso = data.recordedAt || new Date().toISOString();
      const device = req.device;

      const hasLocation =
        typeof data.latitude === 'number' && typeof data.longitude === 'number';

      const tx = db.transaction(() => {
        if (hasLocation) {
          db.prepare(
            `UPDATE devices
             SET battery_pct = ?, csq = ?, gps_fix = ?, firmware_version = ?,
                 last_heartbeat_at = ?, last_lat = ?, last_lng = ?, last_location_at = ?,
                 updated_at = ?
             WHERE id = ?`
          ).run(
            data.batteryLevel,
            data.signalStrengthCsq,
            data.gpsFix ? 1 : 0,
            data.firmwareVersion,
            nowIso,
            data.latitude,
            data.longitude,
            nowIso,
            new Date().toISOString(),
            device.id
          );

          db.prepare(
            `INSERT INTO location_history (device_id, student_id, alert_id, latitude, longitude, gps_fix, recorded_at)
             VALUES (?, ?, NULL, ?, ?, ?, ?)`
          ).run(
            device.id,
            device.student_id ?? null,
            data.latitude,
            data.longitude,
            data.gpsFix ? 1 : 0,
            nowIso
          );
        } else {
          db.prepare(
            `UPDATE devices
             SET battery_pct = ?, csq = ?, gps_fix = ?, firmware_version = ?,
                 last_heartbeat_at = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            data.batteryLevel,
            data.signalStrengthCsq,
            data.gpsFix ? 1 : 0,
            data.firmwareVersion,
            nowIso,
            new Date().toISOString(),
            device.id
          );
        }
      });

      tx();

      const updatedDevice = db
        .prepare(`SELECT * FROM devices WHERE id = ?`)
        .get(device.id);
      const openAlert = db
        .prepare(
          `SELECT status FROM alerts WHERE device_id = ? AND status IN ('ACTIVE', 'ACKNOWLEDGED') ORDER BY triggered_at DESC LIMIT 1`
        )
        .get(device.id);
      const statusInfo = computeDeviceStatus(
        updatedDevice,
        openAlert ? openAlert.status : null,
        Date.now(),
        config.offlineThresholdMs
      );

      sseHub.broadcast(
        'device_updated',
        {
          deviceId: device.id,
          studentId: updatedDevice.student_id,
          isOnline: statusInfo.isOnline,
          mapState: statusInfo.mapState,
          lastHeartbeatAt: updatedDevice.last_heartbeat_at,
          batteryPct: updatedDevice.battery_pct,
          csq: updatedDevice.csq,
          gpsFix: Boolean(updatedDevice.gps_fix),
          firmwareVersion: updatedDevice.firmware_version,
        },
        updatedDevice.student_id
      );

      res.json({
        ok: true,
        deviceId: device.id,
        recordedAt: nowIso,
      });
    }
  );

  router.post(
    '/devices/:id/alerts',
    authenticateDevice(db, rateLimiter),
    (req, res) => {
      const parsed = triggerAlertSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: 'Invalid alert payload',
          details: parsed.error.flatten(),
        });
      }

      const data = parsed.data;
      const device = req.device;
      const nowIso = new Date().toISOString();

      let createdAlertId;

      const tx = db.transaction(() => {
        const alertInsert = db
          .prepare(
            `INSERT INTO alerts (
              device_id, student_id, external_alert_id, status, triggered_at,
              latitude, longitude, gps_fix, created_at, updated_at
            ) VALUES (?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, ?)`
          )
          .run(
            device.id,
            device.student_id ?? null,
            data.clientAlertId ?? null,
            data.triggerTime,
            data.latitude,
            data.longitude,
            data.gpsFix ? 1 : 0,
            nowIso,
            nowIso
          );

        createdAlertId = Number(alertInsert.lastInsertRowid);

        db.prepare(
          `UPDATE devices
           SET last_lat = ?, last_lng = ?, last_location_at = ?, gps_fix = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          data.latitude,
          data.longitude,
          data.triggerTime,
          data.gpsFix ? 1 : 0,
          nowIso,
          device.id
        );

        db.prepare(
          `INSERT INTO location_history (device_id, student_id, alert_id, latitude, longitude, gps_fix, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          device.id,
          device.student_id ?? null,
          createdAlertId,
          data.latitude,
          data.longitude,
          data.gpsFix ? 1 : 0,
          data.triggerTime
        );

        const insertDelivery = db.prepare(
          `INSERT INTO alert_sms_deliveries (
            alert_id, contact_id, contact_name, phone_masked, status, retry_count, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)`
        );

        for (const item of data.deliveryResults) {
          let contactName = item.contactName || '';
          let phoneMasked = '***';
          let resolvedContactId = null;

          if (item.contactId && device.student_id) {
            const contact = db
              .prepare(
                `SELECT id, name, phone_e164 FROM emergency_contacts WHERE id = ? AND student_id = ?`
              )
              .get(item.contactId, device.student_id);
            if (contact) {
              resolvedContactId = contact.id;
              if (!contactName) contactName = contact.name;
              phoneMasked = maskPhone(contact.phone_e164);
            }
          }

          if (phoneMasked === '***') {
            if (item.phone) {
              phoneMasked = maskPhone(item.phone);
            } else if (item.phoneMasked) {
              phoneMasked = item.phoneMasked.startsWith('***')
                ? item.phoneMasked
                : maskPhone(item.phoneMasked);
            }
          }

          insertDelivery.run(
            createdAlertId,
            resolvedContactId,
            contactName || 'Emergency Contact',
            phoneMasked,
            item.status,
            item.retryCount ?? 0,
            nowIso
          );
        }

        db.prepare(
          `INSERT INTO alert_events (
            alert_id, actor_type, actor_user_id, actor_name, event_type, from_status, to_status, note, created_at
          ) VALUES (?, 'device', NULL, ?, 'TRIGGERED', NULL, 'ACTIVE', ?, ?)`
        ).run(
          createdAlertId,
          device.id,
          data.gpsFix ? 'Panic button triggered with GPS fix' : 'Panic button triggered (last known/unfixed GPS)',
          nowIso
        );
      });

      tx();

      const student = device.student_id
        ? db.prepare(`SELECT id, full_name, student_code FROM students WHERE id = ?`).get(device.student_id)
        : null;

      sseHub.broadcast(
        'alert_created',
        {
          alertId: createdAlertId,
          deviceId: device.id,
          studentId: device.student_id,
          studentName: student ? student.full_name : null,
          status: 'ACTIVE',
          triggeredAt: data.triggerTime,
          gpsFix: data.gpsFix,
        },
        device.student_id
      );

      res.status(201).json({
        ok: true,
        alertId: createdAlertId,
        deviceId: device.id,
        status: 'ACTIVE',
        triggeredAt: data.triggerTime,
        deliveryCount: data.deliveryResults.length,
      });
    }
  );

  router.post(
    '/devices/:id/alerts/:alertId/cancel',
    authenticateDevice(db, rateLimiter),
    (req, res) => {
      const parsed = cancelAlertSchema.safeParse(req.body || {});
      if (!parsed.success) {
        return res.status(400).json({
          error: 'Invalid cancellation payload',
          details: parsed.error.flatten(),
        });
      }

      const device = req.device;
      const rawAlertId = req.params.alertId;
      const numericId = /^\d+$/.test(rawAlertId) ? Number.parseInt(rawAlertId, 10) : null;

      const alert = numericId !== null
        ? db
            .prepare(`SELECT * FROM alerts WHERE device_id = ? AND (id = ? OR external_alert_id = ?)`)
            .get(device.id, numericId, rawAlertId)
        : db
            .prepare(`SELECT * FROM alerts WHERE device_id = ? AND external_alert_id = ?`)
            .get(device.id, rawAlertId);

      if (!alert) {
        return res.status(404).json({ error: 'Alert not found for this device' });
      }

      if (['RESOLVED', 'FALSE_ALARM', 'CANCELLED'].includes(alert.status)) {
        return res.status(409).json({
          error: `Alert cannot be cancelled from status ${alert.status}`,
        });
      }

      const cancelledAt = parsed.data.cancelledAt || new Date().toISOString();
      const nowIso = new Date().toISOString();
      const note = parsed.data.reason || 'Student cancelled alert via device long press';

      const tx = db.transaction(() => {
        db.prepare(
          `UPDATE alerts
           SET status = 'CANCELLED', cancelled_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(cancelledAt, nowIso, alert.id);

        db.prepare(
          `INSERT INTO alert_events (
            alert_id, actor_type, actor_user_id, actor_name, event_type, from_status, to_status, note, created_at
          ) VALUES (?, 'device', NULL, ?, 'CANCELLED', ?, 'CANCELLED', ?, ?)`
        ).run(alert.id, device.id, alert.status, note, nowIso);
      });

      tx();

      sseHub.broadcast(
        'alert_updated',
        {
          alertId: alert.id,
          deviceId: device.id,
          studentId: alert.student_id,
          status: 'CANCELLED',
          cancelledAt,
        },
        alert.student_id
      );

      res.json({
        ok: true,
        alertId: alert.id,
        status: 'CANCELLED',
        cancelledAt,
      });
    }
  );

  return router;
}

module.exports = { createDeviceApiRouter };
