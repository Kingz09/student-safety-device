const config = require('../config');
const { hashToken, safeEqualHex } = require('../utils/crypto');

/**
 * Resolve the authenticated user from session cookie or Authorization Bearer token.
 */
function authenticateUser(db) {
  return (req, res, next) => {
    let rawToken = req.cookies ? req.cookies[config.cookieName] : null;
    if (!rawToken && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      rawToken = req.headers.authorization.slice(7).trim();
    }

    if (!rawToken) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const tokenHash = hashToken(rawToken);
    const sessionRow = db
      .prepare(
        `SELECT s.id AS session_id, s.expires_at,
                u.id AS user_id, u.email, u.name, u.role, u.is_active
         FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`
      )
      .get(tokenHash);

    if (!sessionRow) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }

    if (Date.parse(sessionRow.expires_at) <= Date.now()) {
      db.prepare(`DELETE FROM sessions WHERE id = ?`).run(sessionRow.session_id);
      return res.status(401).json({ error: 'Session expired' });
    }

    if (!sessionRow.is_active) {
      return res.status(403).json({ error: 'Account is disabled' });
    }

    let allowedStudentIds = null;
    if (sessionRow.role === 'parent') {
      const links = db
        .prepare(`SELECT student_id FROM parent_students WHERE user_id = ?`)
        .all(sessionRow.user_id);
      allowedStudentIds = new Set(links.map((r) => r.student_id));
    }

    req.user = {
      id: sessionRow.user_id,
      email: sessionRow.email,
      name: sessionRow.name,
      role: sessionRow.role,
      sessionId: sessionRow.session_id,
      allowedStudentIds,
    };

    next();
  };
}

/**
 * Restrict route access to specific user roles.
 */
function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions for this action' });
    }
    next();
  };
}

/**
 * Authenticate a hardware device via Bearer token or X-Device-Token header
 * and enforce per-device rate limiting.
 */
function authenticateDevice(db, rateLimiter) {
  return (req, res, next) => {
    const deviceId = req.params.id;
    let rawToken = req.headers['x-device-token'];
    if (!rawToken && req.headers.authorization && req.headers.authorization.startsWith('Bearer ')) {
      rawToken = req.headers.authorization.slice(7).trim();
    }

    if (!rawToken || !deviceId) {
      return res.status(401).json({ error: 'Device authentication required' });
    }

    const device = db.prepare(`SELECT * FROM devices WHERE id = ?`).get(deviceId);
    const providedHash = hashToken(rawToken);

    if (!device || !safeEqualHex(providedHash, device.token_hash)) {
      return res.status(401).json({ error: 'Unknown device or invalid token' });
    }

    const limit = rateLimiter.check(deviceId);
    res.setHeader('X-RateLimit-Limit', String(rateLimiter.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(limit.remaining));

    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      return res.status(429).json({
        error: 'Rate limit exceeded for device',
        retryAfterSec: limit.retryAfterSec,
      });
    }

    req.device = device;
    next();
  };
}

function getClientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length > 0) {
    return fwd.split(',')[0].trim();
  }
  return req.ip || req.socket?.remoteAddress || '';
}

module.exports = {
  authenticateUser,
  requireRole,
  authenticateDevice,
  getClientIp,
};
