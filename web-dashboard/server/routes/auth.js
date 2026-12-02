const express = require('express');
const config = require('../config');
const { loginSchema } = require('../validators');
const { verifyPassword, generateToken, hashToken } = require('../utils/crypto');
const { writeAuditLog } = require('../services/auditAndRetention');
const { authenticateUser, getClientIp } = require('../middleware/auth');

function createAuthRouter(db) {
  const router = express.Router();

  router.post('/login', (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid login payload', details: parsed.error.flatten() });
    }

    const email = parsed.data.email.toLowerCase();
    const { password } = parsed.data;
    const ipAddress = getClientIp(req);

    const user = db.prepare(`SELECT * FROM users WHERE LOWER(email) = ?`).get(email);
    if (!user || !user.is_active || !verifyPassword(password, user.password_hash)) {
      writeAuditLog(db, {
        userId: user ? user.id : null,
        userEmail: email,
        role: user ? user.role : 'unknown',
        action: 'LOGIN_FAILED',
        resourceType: 'session',
        ipAddress,
        details: user && !user.is_active ? 'Account disabled' : 'Invalid credentials',
      });
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const rawToken = generateToken(32);
    const tokenHash = hashToken(rawToken);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + config.sessionTtlHours * 3600 * 1000).toISOString();

    db.prepare(
      `INSERT INTO sessions (user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?)`
    ).run(user.id, tokenHash, expiresAt, now.toISOString());

    writeAuditLog(db, {
      userId: user.id,
      userEmail: user.email,
      role: user.role,
      action: 'LOGIN_SUCCESS',
      resourceType: 'session',
      ipAddress,
      details: 'User logged in',
    });

    res.cookie(config.cookieName, rawToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.isProd && !config.allowInsecureHttp,
      maxAge: config.sessionTtlHours * 3600 * 1000,
      path: '/',
    });

    const linkedStudents =
      user.role === 'parent'
        ? db
            .prepare(
              `SELECT s.id, s.full_name, s.student_code
               FROM parent_students ps
               JOIN students s ON s.id = ps.student_id
               WHERE ps.user_id = ?`
            )
            .all(user.id)
        : [];

    res.json({
      token: rawToken,
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        linkedStudents,
      },
    });
  });

  router.post('/logout', authenticateUser(db), (req, res) => {
    db.prepare(`DELETE FROM sessions WHERE id = ?`).run(req.user.sessionId);
    writeAuditLog(db, {
      userId: req.user.id,
      userEmail: req.user.email,
      role: req.user.role,
      action: 'LOGOUT',
      resourceType: 'session',
      ipAddress: getClientIp(req),
      details: 'User logged out',
    });
    res.clearCookie(config.cookieName, { path: '/' });
    res.json({ ok: true });
  });

  router.get('/me', authenticateUser(db), (req, res) => {
    const linkedStudents =
      req.user.role === 'parent'
        ? db
            .prepare(
              `SELECT s.id, s.full_name, s.student_code
               FROM parent_students ps
               JOIN students s ON s.id = ps.student_id
               WHERE ps.user_id = ?`
            )
            .all(req.user.id)
        : [];

    res.json({
      user: {
        id: req.user.id,
        email: req.user.email,
        name: req.user.name,
        role: req.user.role,
        linkedStudents,
      },
    });
  });

  return router;
}

module.exports = { createAuthRouter };
