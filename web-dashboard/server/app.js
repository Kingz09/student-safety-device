const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const defaultConfig = require('./config');
const { createDatabase } = require('./db');
const { SseHub } = require('./services/sseHub');
const { DeviceRateLimiter } = require('./services/rateLimiter');
const { purgeExpiredRecords } = require('./services/auditAndRetention');
const { enforceHttpsInProduction, securityHeaders } = require('./middleware/security');
const { requestLogger, logError } = require('./utils/logger');
const { createAuthRouter } = require('./routes/auth');
const { createDeviceApiRouter } = require('./routes/deviceApi');
const { createConsoleRouter } = require('./routes/console');
const { createAdminRouter } = require('./routes/admin');
const { createPrivacyRouter } = require('./routes/privacy');

function createApp(options = {}) {
  const config = { ...defaultConfig, ...(options.config || {}) };
  const db = options.db || createDatabase(config.dbPath);
  const sseHub = options.sseHub || new SseHub();
  const rateLimiter =
    options.rateLimiter ||
    new DeviceRateLimiter(config.deviceRateLimitMax, config.deviceRateLimitWindowMs);

  const app = express();

  if (config.trustProxy) {
    app.set('trust proxy', 1);
  }

  app.use(securityHeaders());
  app.use(enforceHttpsInProduction(config));
  app.use(express.json({ limit: '256kb' }));
  app.use(cookieParser());
  app.use(requestLogger);

  app.get('/api/health', (req, res) => {
    res.json({ ok: true, serverTimeUtc: new Date().toISOString() });
  });

  app.use('/api/auth', createAuthRouter(db));
  app.use('/api', createPrivacyRouter(db));
  app.use('/api/v1', createDeviceApiRouter(db, rateLimiter, sseHub, config));
  app.use('/api', createConsoleRouter(db, sseHub, config));
  app.use('/api', createAdminRouter(db, config));

  // Serve built frontend in production or when dist/ exists
  const distDir = path.resolve(process.cwd(), 'dist');
  if (fs.existsSync(distDir)) {
    app.use(express.static(distDir));
    app.get(/^(?!\/api).*/, (req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Error handler (privacy-safe: never echoes sensitive payload)
  app.use((err, req, res, _next) => {
    logError('Unhandled server error', err);
    if (err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Malformed JSON body' });
    }
    res.status(500).json({ error: 'Internal server error' });
  });

  // Run initial retention purge
  purgeExpiredRecords(db, Date.now(), config.defaultRetentionDays);

  return { app, db, sseHub, rateLimiter, config };
}

module.exports = { createApp };
