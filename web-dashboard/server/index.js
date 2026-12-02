const config = require('./config');
const { createApp } = require('./app');
const { purgeExpiredRecords } = require('./services/auditAndRetention');
const { logInfo } = require('./utils/logger');

const { app, db, sseHub } = createApp();

// Run retention cleanup every hour
const retentionInterval = setInterval(() => {
  const result = purgeExpiredRecords(db, Date.now(), config.defaultRetentionDays);
  if (result.deletedLocationRows > 0) {
    logInfo(`Retention purge removed ${result.deletedLocationRows} expired location record(s)`);
  }
}, 60 * 60 * 1000);

const server = app.listen(config.port, config.host, () => {
  logInfo(`Student Safety Dashboard API listening on http://${config.host}:${config.port} (${config.nodeEnv})`);
});

function shutdown() {
  clearInterval(retentionInterval);
  sseHub.closeAll();
  server.close(() => {
    db.close();
    process.exit(0);
  });
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
