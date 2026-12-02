import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import request from 'supertest';

const { createApp } = require('../server/app');
const { createDatabase } = require('../server/db');
const { hashPassword, hashToken } = require('../server/utils/crypto');
const { computeDeviceStatus, purgeExpiredRecords } = require('../server/services/auditAndRetention');
const { redactMessage } = require('../server/utils/logger');

function setupTestEnv({ rateLimitMax = 60, isProd = false, allowInsecureHttp = false } = {}) {
  const db = createDatabase(':memory:');
  const nowIso = new Date().toISOString();

  // Seed test users with synthetic test-only secrets
  db.prepare(
    `INSERT INTO users (email, name, role, password_hash, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`
  ).run('admin@test.local', 'Test Admin', 'admin', hashPassword('TestAdminPass!1'), nowIso, nowIso);

  db.prepare(
    `INSERT INTO users (email, name, role, password_hash, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`
  ).run('security@test.local', 'Test Security', 'security', hashPassword('TestSecPass!1'), nowIso, nowIso);

  db.prepare(
    `INSERT INTO users (email, name, role, password_hash, is_active, created_at, updated_at)
     VALUES (?, ?, ?, ?, 1, ?, ?)`
  ).run('parent1@test.local', 'Parent One', 'parent', hashPassword('TestParentPass!1'), nowIso, nowIso);

  const parentUser = db.prepare(`SELECT id FROM users WHERE email = 'parent1@test.local'`).get();

  // Two students
  const s1 = db
    .prepare(
      `INSERT INTO students (full_name, student_code, grade, notes, created_at, updated_at)
       VALUES ('Student Alpha', 'STU-1', 'Grade 7', '', ?, ?)`
    )
    .run(nowIso, nowIso);
  const s2 = db
    .prepare(
      `INSERT INTO students (full_name, student_code, grade, notes, created_at, updated_at)
       VALUES ('Student Beta', 'STU-2', 'Grade 8', '', ?, ?)`
    )
    .run(nowIso, nowIso);

  const student1Id = Number(s1.lastInsertRowid);
  const student2Id = Number(s2.lastInsertRowid);

  // Parent One only linked to Student Alpha
  db.prepare(`INSERT INTO parent_students (user_id, student_id) VALUES (?, ?)`).run(
    parentUser.id,
    student1Id
  );

  // Contacts
  db.prepare(
    `INSERT INTO emergency_contacts (student_id, name, relationship, phone_e164, priority, created_at, updated_at)
     VALUES (?, 'Mom Alpha', 'Mother', '+15550004821', 1, ?, ?)`
  ).run(student1Id, nowIso, nowIso);

  db.prepare(
    `INSERT INTO emergency_contacts (student_id, name, relationship, phone_e164, priority, created_at, updated_at)
     VALUES (?, 'Dad Beta', 'Father', '+15550009999', 1, ?, ?)`
  ).run(student2Id, nowIso, nowIso);

  // Two devices
  const token1 = 'test-device-token-alpha-1234';
  const token2 = 'test-device-token-beta-5678';

  db.prepare(
    `INSERT INTO devices (id, label, student_id, token_hash, token_prefix, created_at, updated_at)
     VALUES ('DEV-1', 'Band 1', ?, ?, 'test-d', ?, ?)`
  ).run(student1Id, hashToken(token1), nowIso, nowIso);

  db.prepare(
    `INSERT INTO devices (id, label, student_id, token_hash, token_prefix, created_at, updated_at)
     VALUES ('DEV-2', 'Pendant 2', ?, ?, 'test-d', ?, ?)`
  ).run(student2Id, hashToken(token2), nowIso, nowIso);

  const { app, sseHub } = createApp({
    db,
    config: {
      isProd,
      allowInsecureHttp,
      deviceRateLimitMax: rateLimitMax,
      deviceRateLimitWindowMs: 60000,
      offlineThresholdMs: 300000,
      defaultRetentionDays: 30,
    },
  });

  return { app, db, sseHub, student1Id, student2Id, token1, token2 };
}

async function loginAs(app, email, password) {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return res.body.token;
}

describe('Student Safety Dashboard API & Logic', () => {
  let ctx;

  beforeEach(() => {
    ctx = setupTestEnv();
  });

  afterEach(() => {
    ctx.sseHub.closeAll();
    ctx.db.close();
  });

  describe('Device Integration API (/api/v1/devices)', () => {
    it('rejects unknown devices and invalid tokens', async () => {
      const unknownRes = await request(ctx.app)
        .post('/api/v1/devices/DEV-UNKNOWN/heartbeat')
        .set('Authorization', 'Bearer some-token')
        .send({ batteryLevel: 80, signalStrengthCsq: 20, gpsFix: true, firmwareVersion: '1.0.0' });
      expect(unknownRes.status).toBe(401);

      const badTokenRes = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/heartbeat')
        .set('Authorization', 'Bearer wrong-token')
        .send({ batteryLevel: 80, signalStrengthCsq: 20, gpsFix: true, firmwareVersion: '1.0.0' });
      expect(badTokenRes.status).toBe(401);
    });

    it('validates heartbeat payloads and updates device telemetry', async () => {
      const badPayload = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/heartbeat')
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send({ batteryLevel: 150, signalStrengthCsq: 50, gpsFix: true, firmwareVersion: '1.0.0' });
      expect(badPayload.status).toBe(400);

      const okRes = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/heartbeat')
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send({
          batteryLevel: 82,
          signalStrengthCsq: 21,
          gpsFix: true,
          firmwareVersion: 'fw-1.4.2',
          latitude: 37.779,
          longitude: -122.419,
        });
      expect(okRes.status).toBe(200);
      expect(okRes.body.ok).toBe(true);

      const row = ctx.db.prepare(`SELECT * FROM devices WHERE id = 'DEV-1'`).get();
      expect(row.battery_pct).toBe(82);
      expect(row.csq).toBe(21);
      expect(row.firmware_version).toBe('fw-1.4.2');
    });

    it('creates an alert, masks contact phone numbers, and allows long-press cancellation', async () => {
      const triggerRes = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/alerts')
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send({
          clientAlertId: 'esp-alert-99',
          triggerTime: new Date().toISOString(),
          latitude: 37.7793,
          longitude: -122.4193,
          gpsFix: true,
          deliveryResults: [
            { contactName: 'Mom Alpha', phone: '+15550004821', status: 'sent', retryCount: 0 },
            { contactName: 'Backup', phone: '+15550001122', status: 'retrying', retryCount: 2 },
          ],
        });
      expect(triggerRes.status).toBe(201);
      expect(triggerRes.body.status).toBe('ACTIVE');
      const alertId = triggerRes.body.alertId;

      const deliveries = ctx.db
        .prepare(`SELECT phone_masked, status, retry_count FROM alert_sms_deliveries WHERE alert_id = ?`)
        .all(alertId);
      expect(deliveries).toHaveLength(2);
      expect(deliveries[0].phone_masked).toBe('***4821');
      expect(deliveries[1].phone_masked).toBe('***1122');

      // Cancel via clientAlertId
      const cancelRes = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/alerts/esp-alert-99/cancel')
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send({ reason: 'Long press cancel' });
      expect(cancelRes.status).toBe(200);
      expect(cancelRes.body.status).toBe('CANCELLED');

      // Second cancel fails with 409
      const doubleCancel = await request(ctx.app)
        .post(`/api/v1/devices/DEV-1/alerts/${alertId}/cancel`)
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send({});
      expect(doubleCancel.status).toBe(409);
    });

    it('rate-limits excessive requests per device', async () => {
      ctx.sseHub.closeAll();
      ctx.db.close();
      ctx = setupTestEnv({ rateLimitMax: 2 });

      const payload = {
        batteryLevel: 90,
        signalStrengthCsq: 20,
        gpsFix: true,
        firmwareVersion: '1.0.0',
      };
      const r1 = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/heartbeat')
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send(payload);
      const r2 = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/heartbeat')
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send(payload);
      const r3 = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/heartbeat')
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send(payload);

      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(r3.status).toBe(429);
    });
  });

  describe('Role Permissions, Audit Logging & Phone Masking', () => {
    it('enforces authentication and logs login success/failure', async () => {
      const unauth = await request(ctx.app).get('/api/console');
      expect(unauth.status).toBe(401);

      const badLogin = await request(ctx.app)
        .post('/api/auth/login')
        .send({ email: 'security@test.local', password: 'WrongPassword' });
      expect(badLogin.status).toBe(401);

      await loginAs(ctx.app, 'security@test.local', 'TestSecPass!1');

      const logs = ctx.db.prepare(`SELECT action FROM audit_logs ORDER BY id ASC`).all();
      expect(logs.map((l) => l.action)).toContain('LOGIN_FAILED');
      expect(logs.map((l) => l.action)).toContain('LOGIN_SUCCESS');
    });

    it('isolates parent role to their own child and masks phone numbers for non-admins', async () => {
      // Trigger alerts on both DEV-1 (Student Alpha) and DEV-2 (Student Beta)
      const a1 = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/alerts')
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send({
          triggerTime: new Date().toISOString(),
          latitude: 37.77,
          longitude: -122.41,
          gpsFix: true,
          deliveryResults: [],
        });
      const a2 = await request(ctx.app)
        .post('/api/v1/devices/DEV-2/alerts')
        .set('Authorization', `Bearer ${ctx.token2}`)
        .send({
          triggerTime: new Date().toISOString(),
          latitude: 37.78,
          longitude: -122.42,
          gpsFix: true,
          deliveryResults: [],
        });

      const parentToken = await loginAs(ctx.app, 'parent1@test.local', 'TestParentPass!1');
      const secToken = await loginAs(ctx.app, 'security@test.local', 'TestSecPass!1');
      const adminToken = await loginAs(ctx.app, 'admin@test.local', 'TestAdminPass!1');

      // Parent console only shows DEV-1 & Student Alpha's alert
      const pConsole = await request(ctx.app)
        .get('/api/console')
        .set('Authorization', `Bearer ${parentToken}`);
      expect(pConsole.status).toBe(200);
      expect(pConsole.body.devices.map((d) => d.id)).toEqual(['DEV-1']);
      expect(pConsole.body.activeAlerts.map((a) => a.id)).toEqual([a1.body.alertId]);

      // Parent blocked from viewing Student Beta's alert
      const pForbiddenAlert = await request(ctx.app)
        .get(`/api/alerts/${a2.body.alertId}`)
        .set('Authorization', `Bearer ${parentToken}`);
      expect(pForbiddenAlert.status).toBe(403);

      // Parent blocked from acknowledging alert
      const pAck = await request(ctx.app)
        .patch(`/api/alerts/${a1.body.alertId}/status`)
        .set('Authorization', `Bearer ${parentToken}`)
        .send({ status: 'ACKNOWLEDGED' });
      expect(pAck.status).toBe(403);

      // Security sees masked phone only, Admin sees full phone
      const secStudents = await request(ctx.app)
        .get('/api/students')
        .set('Authorization', `Bearer ${secToken}`);
      expect(secStudents.status).toBe(200);
      expect(secStudents.body.students[0].contacts[0].phoneMasked).toBe('***4821');
      expect(secStudents.body.students[0].contacts[0].phoneE164).toBeUndefined();

      const adminStudents = await request(ctx.app)
        .get('/api/students')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(adminStudents.body.students[0].contacts[0].phoneE164).toBe('+15550004821');

      // Security blocked from admin-only endpoints
      const secCreateStudent = await request(ctx.app)
        .post('/api/students')
        .set('Authorization', `Bearer ${secToken}`)
        .send({ fullName: 'New', studentCode: 'STU-99' });
      expect(secCreateStudent.status).toBe(403);
    });

    it('validates E.164 phone format and max 10 emergency contacts per student', async () => {
      const adminToken = await loginAs(ctx.app, 'admin@test.local', 'TestAdminPass!1');

      const badPhone = await request(ctx.app)
        .post(`/api/students/${ctx.student1Id}/contacts`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ name: 'Bad', relationship: 'Aunt', phoneE164: '555-1234', priority: 1 });
      expect(badPhone.status).toBe(400);

      // Student 1 already has 1 contact; add 9 more to reach 10
      for (let i = 2; i <= 10; i++) {
        const res = await request(ctx.app)
          .post(`/api/students/${ctx.student1Id}/contacts`)
          .set('Authorization', `Bearer ${adminToken}`)
          .send({
            name: `Contact ${i}`,
            relationship: 'Guardian',
            phoneE164: `+1555000100${i}`,
            priority: i,
          });
        expect(res.status).toBe(201);
      }

      // 11th contact must be rejected
      const eleventh = await request(ctx.app)
        .post(`/api/students/${ctx.student1Id}/contacts`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({
          name: 'Contact 11',
          relationship: 'Guardian',
          phoneE164: '+15550009911',
          priority: 10,
        });
      expect(eleventh.status).toBe(400);
    });
  });

  describe('Alert Status Workflow, Notes, and CSV Export', () => {
    it('tracks ACTIVE -> ACKNOWLEDGED -> RESOLVED with response time, notes, and CSV export', async () => {
      const triggeredAt = new Date(Date.now() - 45000).toISOString();
      const createRes = await request(ctx.app)
        .post('/api/v1/devices/DEV-1/alerts')
        .set('Authorization', `Bearer ${ctx.token1}`)
        .send({
          triggerTime: triggeredAt,
          latitude: 37.7793,
          longitude: -122.4193,
          gpsFix: true,
          deliveryResults: [],
        });
      const alertId = createRes.body.alertId;
      const secToken = await loginAs(ctx.app, 'security@test.local', 'TestSecPass!1');

      // Acknowledge
      const ackRes = await request(ctx.app)
        .patch(`/api/alerts/${alertId}/status`)
        .set('Authorization', `Bearer ${secToken}`)
        .send({ status: 'ACKNOWLEDGED', note: 'Guard dispatched to quad' });
      expect(ackRes.status).toBe(200);
      expect(ackRes.body.alert.status).toBe('ACKNOWLEDGED');
      expect(ackRes.body.alert.responseTimeSec).toBeGreaterThanOrEqual(44);

      // Add staff note
      const noteRes = await request(ctx.app)
        .post(`/api/alerts/${alertId}/notes`)
        .set('Authorization', `Bearer ${secToken}`)
        .send({ note: 'Student located safely' });
      expect(noteRes.status).toBe(201);

      // Resolve
      const resRes = await request(ctx.app)
        .patch(`/api/alerts/${alertId}/status`)
        .set('Authorization', `Bearer ${secToken}`)
        .send({ status: 'RESOLVED' });
      expect(resRes.status).toBe(200);
      expect(resRes.body.alert.status).toBe('RESOLVED');

      // Cannot transition back from terminal state
      const invalidBack = await request(ctx.app)
        .patch(`/api/alerts/${alertId}/status`)
        .set('Authorization', `Bearer ${secToken}`)
        .send({ status: 'ACKNOWLEDGED' });
      expect(invalidBack.status).toBe(409);

      // Check incident detail & audit log of location view
      const detail = await request(ctx.app)
        .get(`/api/alerts/${alertId}`)
        .set('Authorization', `Bearer ${secToken}`);
      expect(detail.status).toBe(200);
      expect(detail.body.events.length).toBe(4);
      expect(detail.body.positionHistory.length).toBe(1);

      // Check CSV export
      const csv = await request(ctx.app)
        .get('/api/alerts/export.csv?status=RESOLVED')
        .set('Authorization', `Bearer ${secToken}`);
      expect(csv.status).toBe(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.text).toContain('Student Alpha');
      expect(csv.text).toContain('RESOLVED');
      expect(csv.text).toContain('https://www.google.com/maps?q=');
    });
  });

  describe('Offline Detection, Retention & Privacy Safeguards', () => {
    it('marks devices offline after 5 minutes without a heartbeat', () => {
      const nowMs = Date.parse('2026-12-02T12:00:00.000Z');
      const thresholdMs = 5 * 60 * 1000;

      const onlineDev = { last_heartbeat_at: new Date(nowMs - 4 * 60 * 1000).toISOString() };
      const offlineDev = { last_heartbeat_at: new Date(nowMs - 5 * 60 * 1000 - 1000).toISOString() };
      const neverSeenDev = { last_heartbeat_at: null };

      expect(computeDeviceStatus(onlineDev, null, nowMs, thresholdMs)).toEqual({
        isOnline: true,
        mapState: 'normal',
      });
      expect(computeDeviceStatus(offlineDev, null, nowMs, thresholdMs)).toEqual({
        isOnline: false,
        mapState: 'offline',
      });
      expect(computeDeviceStatus(neverSeenDev, null, nowMs, thresholdMs)).toEqual({
        isOnline: false,
        mapState: 'offline',
      });
      expect(computeDeviceStatus(offlineDev, 'ACTIVE', nowMs, thresholdMs)).toEqual({
        isOnline: false,
        mapState: 'alert_active',
      });
    });

    it('purges location history older than retention days', () => {
      const nowMs = Date.parse('2026-12-02T12:00:00.000Z');
      const oldIso = new Date(nowMs - 31 * 24 * 60 * 60 * 1000).toISOString();
      const recentIso = new Date(nowMs - 5 * 24 * 60 * 60 * 1000).toISOString();

      ctx.db
        .prepare(
          `INSERT INTO location_history (device_id, student_id, latitude, longitude, gps_fix, recorded_at)
           VALUES ('DEV-1', ?, 37.77, -122.41, 1, ?)`
        )
        .run(ctx.student1Id, oldIso);
      ctx.db
        .prepare(
          `INSERT INTO location_history (device_id, student_id, latitude, longitude, gps_fix, recorded_at)
           VALUES ('DEV-1', ?, 37.77, -122.41, 1, ?)`
        )
        .run(ctx.student1Id, recentIso);

      const purge = purgeExpiredRecords(ctx.db, nowMs, 30);
      expect(purge.deletedLocationRows).toBe(1);

      const remaining = ctx.db.prepare(`SELECT COUNT(*) AS cnt FROM location_history`).get();
      expect(remaining.cnt).toBe(1);
    });

    it('enforces HTTPS in production and redacts phone numbers in logger', async () => {
      expect(redactMessage('Contact +15551234821 notified')).toBe('Contact ***4821 notified');

      const prodCtx = setupTestEnv({ isProd: true, allowInsecureHttp: false });
      const httpRes = await request(prodCtx.app).get('/api/health');
      expect(httpRes.status).toBe(403);

      const httpsProxyRes = await request(prodCtx.app)
        .get('/api/health')
        .set('X-Forwarded-Proto', 'https');
      expect(httpsProxyRes.status).toBe(200);

      prodCtx.sseHub.closeAll();
      prodCtx.db.close();
    });
  });
});
