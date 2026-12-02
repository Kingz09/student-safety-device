const express = require('express');
const { authenticateUser, requireRole, getClientIp } = require('../middleware/auth');
const {
  createUserSchema,
  updateUserSchema,
  createStudentSchema,
  updateStudentSchema,
  contactSchema,
  createDeviceSchema,
  updateDeviceSchema,
  retentionSettingSchema,
} = require('../validators');
const { hashPassword, generateToken, hashToken, maskPhone } = require('../utils/crypto');
const {
  writeAuditLog,
  getRetentionDays,
  setRetentionDays,
  purgeExpiredRecords,
} = require('../services/auditAndRetention');

function createAdminRouter(db, config) {
  const router = express.Router();

  router.use(authenticateUser(db));

  /**
   * List students with linked device and emergency contacts.
   * Phone numbers are returned in full ONLY to admin; masked for security and parent.
   */
  router.get('/students', (req, res) => {
    let students;
    if (req.user.role === 'parent') {
      const ids = Array.from(req.user.allowedStudentIds || []);
      if (ids.length === 0) {
        return res.json({ students: [] });
      }
      students = db
        .prepare(
          `SELECT s.*, d.id AS device_id, d.label AS device_label
           FROM students s
           LEFT JOIN devices d ON d.student_id = s.id
           WHERE s.id IN (${ids.map(() => '?').join(',')})
           ORDER BY s.full_name ASC`
        )
        .all(...ids);
    } else {
      students = db
        .prepare(
          `SELECT s.*, d.id AS device_id, d.label AS device_label
           FROM students s
           LEFT JOIN devices d ON d.student_id = s.id
           ORDER BY s.full_name ASC`
        )
        .all();
    }

    const contactStmt = db.prepare(
      `SELECT id, student_id, name, relationship, phone_e164, priority, created_at
       FROM emergency_contacts
       WHERE student_id = ?
       ORDER BY priority ASC, id ASC`
    );

    const parentStmt = db.prepare(
      `SELECT u.id, u.name, u.email
       FROM parent_students ps
       JOIN users u ON u.id = ps.user_id
       WHERE ps.student_id = ?`
    );

    const showFullPhone = req.user.role === 'admin';

    const result = students.map((s) => {
      const contacts = contactStmt.all(s.id).map((c) => {
        const base = {
          id: c.id,
          name: c.name,
          relationship: c.relationship,
          phoneMasked: maskPhone(c.phone_e164),
          priority: c.priority,
        };
        if (showFullPhone) {
          base.phoneE164 = c.phone_e164;
        }
        return base;
      });

      return {
        id: s.id,
        fullName: s.full_name,
        studentCode: s.student_code,
        grade: s.grade,
        notes: s.notes,
        deviceId: s.device_id || null,
        deviceLabel: s.device_label || null,
        parents: showFullPhone ? parentStmt.all(s.id) : undefined,
        contacts,
      };
    });

    res.json({ students: result });
  });

  router.post('/students', requireRole('admin'), (req, res) => {
    const parsed = createStudentSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid student payload', details: parsed.error.flatten() });
    }

    const data = parsed.data;
    const nowIso = new Date().toISOString();

    const existingCode = db
      .prepare(`SELECT id FROM students WHERE student_code = ?`)
      .get(data.studentCode);
    if (existingCode) {
      return res.status(409).json({ error: 'Student code already exists' });
    }

    if (data.deviceId) {
      const dev = db.prepare(`SELECT id FROM devices WHERE id = ?`).get(data.deviceId);
      if (!dev) {
        return res.status(404).json({ error: 'Specified device not found' });
      }
    }

    let createdId;
    const tx = db.transaction(() => {
      const insert = db
        .prepare(
          `INSERT INTO students (full_name, student_code, grade, notes, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`
        )
        .run(data.fullName, data.studentCode, data.grade, data.notes, nowIso, nowIso);
      createdId = Number(insert.lastInsertRowid);

      if (data.deviceId) {
        db.prepare(`UPDATE devices SET student_id = NULL WHERE student_id = ?`).run(createdId);
        db.prepare(`UPDATE devices SET student_id = ?, updated_at = ? WHERE id = ?`).run(
          createdId,
          nowIso,
          data.deviceId
        );
      }

      if (Array.isArray(data.parentUserIds)) {
        const linkStmt = db.prepare(
          `INSERT OR IGNORE INTO parent_students (user_id, student_id) VALUES (?, ?)`
        );
        for (const uid of data.parentUserIds) {
          const parentUser = db
            .prepare(`SELECT id FROM users WHERE id = ? AND role = 'parent'`)
            .get(uid);
          if (parentUser) {
            linkStmt.run(uid, createdId);
          }
        }
      }
    });

    tx();

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'CREATE_STUDENT',
      resourceType: 'student',
      resourceId: createdId,
      ipAddress: getClientIp(req),
      details: `Created student ${data.studentCode}`,
    });

    res.status(201).json({ ok: true, id: createdId });
  });

  router.patch('/students/:id', requireRole('admin'), (req, res) => {
    const studentId = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(studentId)) {
      return res.status(400).json({ error: 'Invalid student ID' });
    }

    const parsed = updateStudentSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid student update payload', details: parsed.error.flatten() });
    }

    const existing = db.prepare(`SELECT * FROM students WHERE id = ?`).get(studentId);
    if (!existing) {
      return res.status(404).json({ error: 'Student not found' });
    }

    const data = parsed.data;
    const nowIso = new Date().toISOString();

    if (data.studentCode && data.studentCode !== existing.student_code) {
      const dup = db
        .prepare(`SELECT id FROM students WHERE student_code = ? AND id != ?`)
        .get(data.studentCode, studentId);
      if (dup) {
        return res.status(409).json({ error: 'Student code already exists' });
      }
    }

    if (data.deviceId) {
      const dev = db.prepare(`SELECT id FROM devices WHERE id = ?`).get(data.deviceId);
      if (!dev) {
        return res.status(404).json({ error: 'Specified device not found' });
      }
    }

    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE students
         SET full_name = ?, student_code = ?, grade = ?, notes = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        data.fullName ?? existing.full_name,
        data.studentCode ?? existing.student_code,
        data.grade ?? existing.grade,
        data.notes ?? existing.notes,
        nowIso,
        studentId
      );

      if (data.deviceId !== undefined) {
        db.prepare(`UPDATE devices SET student_id = NULL, updated_at = ? WHERE student_id = ?`).run(
          nowIso,
          studentId
        );
        if (data.deviceId !== null) {
          db.prepare(`UPDATE devices SET student_id = ?, updated_at = ? WHERE id = ?`).run(
            studentId,
            nowIso,
            data.deviceId
          );
        }
      }

      if (Array.isArray(data.parentUserIds)) {
        db.prepare(`DELETE FROM parent_students WHERE student_id = ?`).run(studentId);
        const linkStmt = db.prepare(
          `INSERT OR IGNORE INTO parent_students (user_id, student_id) VALUES (?, ?)`
        );
        for (const uid of data.parentUserIds) {
          const parentUser = db
            .prepare(`SELECT id FROM users WHERE id = ? AND role = 'parent'`)
            .get(uid);
          if (parentUser) {
            linkStmt.run(uid, studentId);
          }
        }
      }
    });

    tx();

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'UPDATE_STUDENT',
      resourceType: 'student',
      resourceId: studentId,
      ipAddress: getClientIp(req),
      details: 'Updated student profile/links',
    });

    res.json({ ok: true });
  });

  router.delete('/students/:id', requireRole('admin'), (req, res) => {
    const studentId = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(studentId)) {
      return res.status(400).json({ error: 'Invalid student ID' });
    }
    const existing = db.prepare(`SELECT id, student_code FROM students WHERE id = ?`).get(studentId);
    if (!existing) {
      return res.status(404).json({ error: 'Student not found' });
    }
    db.prepare(`DELETE FROM students WHERE id = ?`).run(studentId);
    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'DELETE_STUDENT',
      resourceType: 'student',
      resourceId: studentId,
      ipAddress: getClientIp(req),
      details: `Deleted student ${existing.student_code}`,
    });
    res.json({ ok: true });
  });

  /**
   * Emergency contact CRUD (max 10 per student, international E.164 validation).
   */
  router.post('/students/:id/contacts', requireRole('admin'), (req, res) => {
    const studentId = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(studentId)) {
      return res.status(400).json({ error: 'Invalid student ID' });
    }

    const student = db.prepare(`SELECT id FROM students WHERE id = ?`).get(studentId);
    if (!student) {
      return res.status(404).json({ error: 'Student not found' });
    }

    const parsed = contactSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid emergency contact', details: parsed.error.flatten() });
    }

    const countRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM emergency_contacts WHERE student_id = ?`)
      .get(studentId);
    if (countRow.cnt >= 10) {
      return res.status(400).json({ error: 'Maximum of 10 emergency contacts per student reached' });
    }

    const data = parsed.data;
    const nowIso = new Date().toISOString();
    const insert = db
      .prepare(
        `INSERT INTO emergency_contacts (
          student_id, name, relationship, phone_e164, priority, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(studentId, data.name, data.relationship, data.phoneE164, data.priority, nowIso, nowIso);

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'ADD_EMERGENCY_CONTACT',
      resourceType: 'student',
      resourceId: studentId,
      ipAddress: getClientIp(req),
      details: `Added contact ending ${maskPhone(data.phoneE164)}`,
    });

    res.status(201).json({
      ok: true,
      contact: {
        id: Number(insert.lastInsertRowid),
        name: data.name,
        relationship: data.relationship,
        phoneE164: data.phoneE164,
        phoneMasked: maskPhone(data.phoneE164),
        priority: data.priority,
      },
    });
  });

  router.delete('/students/:id/contacts/:contactId', requireRole('admin'), (req, res) => {
    const studentId = Number.parseInt(req.params.id, 10);
    const contactId = Number.parseInt(req.params.contactId, 10);
    if (!Number.isFinite(studentId) || !Number.isFinite(contactId)) {
      return res.status(400).json({ error: 'Invalid IDs' });
    }
    const existing = db
      .prepare(`SELECT id, phone_e164 FROM emergency_contacts WHERE id = ? AND student_id = ?`)
      .get(contactId, studentId);
    if (!existing) {
      return res.status(404).json({ error: 'Emergency contact not found' });
    }

    db.prepare(`DELETE FROM emergency_contacts WHERE id = ?`).run(contactId);
    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'DELETE_EMERGENCY_CONTACT',
      resourceType: 'student',
      resourceId: studentId,
      ipAddress: getClientIp(req),
      details: `Removed contact ending ${maskPhone(existing.phone_e164)}`,
    });
    res.json({ ok: true });
  });

  /**
   * Admin device provisioning and token rotation.
   */
  router.post('/devices', requireRole('admin'), (req, res) => {
    const parsed = createDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid device payload', details: parsed.error.flatten() });
    }

    const data = parsed.data;
    const existing = db.prepare(`SELECT id FROM devices WHERE id = ?`).get(data.id);
    if (existing) {
      return res.status(409).json({ error: 'Device ID already exists' });
    }

    if (data.studentId) {
      const stu = db.prepare(`SELECT id FROM students WHERE id = ?`).get(data.studentId);
      if (!stu) {
        return res.status(404).json({ error: 'Student not found' });
      }
    }

    const rawToken = data.token || generateToken(24);
    const tokenHash = hashToken(rawToken);
    const tokenPrefix = rawToken.slice(0, 6);
    const nowIso = new Date().toISOString();

    const tx = db.transaction(() => {
      if (data.studentId) {
        db.prepare(`UPDATE devices SET student_id = NULL, updated_at = ? WHERE student_id = ?`).run(
          nowIso,
          data.studentId
        );
      }
      db.prepare(
        `INSERT INTO devices (id, label, student_id, token_hash, token_prefix, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(data.id, data.label, data.studentId ?? null, tokenHash, tokenPrefix, nowIso, nowIso);
    });

    tx();

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'CREATE_DEVICE',
      resourceType: 'device',
      resourceId: data.id,
      ipAddress: getClientIp(req),
      details: 'Provisioned new safety device',
    });

    res.status(201).json({
      ok: true,
      device: {
        id: data.id,
        label: data.label,
        studentId: data.studentId ?? null,
        tokenPrefix,
      },
      deviceToken: rawToken,
    });
  });

  router.patch('/devices/:id', requireRole('admin'), (req, res) => {
    const deviceId = req.params.id;
    const parsed = updateDeviceSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid device update payload', details: parsed.error.flatten() });
    }

    const existing = db.prepare(`SELECT * FROM devices WHERE id = ?`).get(deviceId);
    if (!existing) {
      return res.status(404).json({ error: 'Device not found' });
    }

    const data = parsed.data;
    if (data.studentId) {
      const stu = db.prepare(`SELECT id FROM students WHERE id = ?`).get(data.studentId);
      if (!stu) {
        return res.status(404).json({ error: 'Student not found' });
      }
    }

    const nowIso = new Date().toISOString();
    let rotatedToken = null;
    let tokenHash = existing.token_hash;
    let tokenPrefix = existing.token_prefix;

    if (data.rotateToken) {
      rotatedToken = generateToken(24);
      tokenHash = hashToken(rotatedToken);
      tokenPrefix = rotatedToken.slice(0, 6);
    }

    const tx = db.transaction(() => {
      if (data.studentId !== undefined && data.studentId !== null) {
        db.prepare(`UPDATE devices SET student_id = NULL, updated_at = ? WHERE student_id = ?`).run(
          nowIso,
          data.studentId
        );
      }

      db.prepare(
        `UPDATE devices
         SET label = ?, student_id = ?, token_hash = ?, token_prefix = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        data.label ?? existing.label,
        data.studentId !== undefined ? data.studentId : existing.student_id,
        tokenHash,
        tokenPrefix,
        nowIso,
        deviceId
      );
    });

    tx();

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: data.rotateToken ? 'ROTATE_DEVICE_TOKEN' : 'UPDATE_DEVICE',
      resourceType: 'device',
      resourceId: deviceId,
      ipAddress: getClientIp(req),
      details: data.rotateToken ? 'Rotated device API token' : 'Updated device metadata/assignment',
    });

    res.json({
      ok: true,
      deviceToken: rotatedToken || undefined,
    });
  });

  /**
   * User management (Admin only).
   */
  router.get('/users', requireRole('admin'), (req, res) => {
    const users = db
      .prepare(`SELECT id, email, name, role, is_active, created_at FROM users ORDER BY id ASC`)
      .all();

    const linkStmt = db.prepare(`SELECT student_id FROM parent_students WHERE user_id = ?`);

    res.json({
      users: users.map((u) => ({
        id: u.id,
        email: u.email,
        name: u.name,
        role: u.role,
        isActive: Boolean(u.is_active),
        createdAt: u.created_at,
        studentIds: u.role === 'parent' ? linkStmt.all(u.id).map((r) => r.student_id) : [],
      })),
    });
  });

  router.post('/users', requireRole('admin'), (req, res) => {
    const parsed = createUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid user payload', details: parsed.error.flatten() });
    }

    const data = parsed.data;
    const email = data.email.toLowerCase();
    const existing = db.prepare(`SELECT id FROM users WHERE LOWER(email) = ?`).get(email);
    if (existing) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const nowIso = new Date().toISOString();
    const passwordHash = hashPassword(data.password);
    let createdId;

    const tx = db.transaction(() => {
      const insert = db
        .prepare(
          `INSERT INTO users (email, name, role, password_hash, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, 1, ?, ?)`
        )
        .run(email, data.name, data.role, passwordHash, nowIso, nowIso);
      createdId = Number(insert.lastInsertRowid);

      if (data.role === 'parent' && Array.isArray(data.studentIds)) {
        const linkStmt = db.prepare(
          `INSERT OR IGNORE INTO parent_students (user_id, student_id) VALUES (?, ?)`
        );
        for (const sid of data.studentIds) {
          linkStmt.run(createdId, sid);
        }
      }
    });

    tx();

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'CREATE_USER',
      resourceType: 'user',
      resourceId: createdId,
      ipAddress: getClientIp(req),
      details: `Created ${data.role} user`,
    });

    res.status(201).json({ ok: true, id: createdId });
  });

  router.patch('/users/:id', requireRole('admin'), (req, res) => {
    const targetId = Number.parseInt(req.params.id, 10);
    if (!Number.isFinite(targetId)) {
      return res.status(400).json({ error: 'Invalid user ID' });
    }

    const parsed = updateUserSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid user update payload', details: parsed.error.flatten() });
    }

    const existing = db.prepare(`SELECT * FROM users WHERE id = ?`).get(targetId);
    if (!existing) {
      return res.status(404).json({ error: 'User not found' });
    }

    const data = parsed.data;
    const nowIso = new Date().toISOString();
    const nextPasswordHash = data.password ? hashPassword(data.password) : existing.password_hash;

    const tx = db.transaction(() => {
      db.prepare(
        `UPDATE users
         SET name = ?, role = ?, is_active = ?, password_hash = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        data.name ?? existing.name,
        data.role ?? existing.role,
        data.isActive !== undefined ? (data.isActive ? 1 : 0) : existing.is_active,
        nextPasswordHash,
        nowIso,
        targetId
      );

      if (Array.isArray(data.studentIds)) {
        db.prepare(`DELETE FROM parent_students WHERE user_id = ?`).run(targetId);
        if ((data.role ?? existing.role) === 'parent') {
          const linkStmt = db.prepare(
            `INSERT OR IGNORE INTO parent_students (user_id, student_id) VALUES (?, ?)`
          );
          for (const sid of data.studentIds) {
            linkStmt.run(targetId, sid);
          }
        }
      }
    });

    tx();

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'UPDATE_USER',
      resourceType: 'user',
      resourceId: targetId,
      ipAddress: getClientIp(req),
      details: 'Updated user account',
    });

    res.json({ ok: true });
  });

  /**
   * Data retention settings & automatic purge trigger.
   */
  router.get('/settings/retention', requireRole('admin'), (req, res) => {
    res.json({
      locationRetentionDays: getRetentionDays(db, config.defaultRetentionDays),
    });
  });

  router.put('/settings/retention', requireRole('admin'), (req, res) => {
    const parsed = retentionSettingSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid retention setting', details: parsed.error.flatten() });
    }

    setRetentionDays(db, parsed.data.locationRetentionDays);
    const purgeResult = purgeExpiredRecords(db, Date.now(), config.defaultRetentionDays);

    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'UPDATE_RETENTION',
      resourceType: 'settings',
      resourceId: 'location_retention_days',
      ipAddress: getClientIp(req),
      details: `Set retention to ${parsed.data.locationRetentionDays} days (purged ${purgeResult.deletedLocationRows} rows)`,
    });

    res.json({
      ok: true,
      locationRetentionDays: purgeResult.retentionDays,
      purgedLocationRows: purgeResult.deletedLocationRows,
    });
  });

  /**
   * Audit log viewer (Admin only).
   */
  router.get('/audit-logs', requireRole('admin'), (req, res) => {
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 100));
    const logs = db
      .prepare(
        `SELECT id, user_id, user_email, role, action, resource_type, resource_id, ip_address, details, created_at
         FROM audit_logs
         ORDER BY id DESC
         LIMIT ?`
      )
      .all(limit);
    res.json({ logs });
  });

  return router;
}

module.exports = { createAdminRouter };
