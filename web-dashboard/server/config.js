const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

function parsePositiveInt(val, fallback) {
  const n = Number.parseInt(val, 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

module.exports = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProd: (process.env.NODE_ENV || 'development') === 'production',
  port: parsePositiveInt(process.env.PORT, 3001),
  host: process.env.HOST || '127.0.0.1',
  dbPath: process.env.DB_PATH || path.resolve(process.cwd(), 'data', 'safety_dashboard.db'),
  allowInsecureHttp: process.env.ALLOW_INSECURE_HTTP === 'true',
  trustProxy: process.env.TRUST_PROXY !== 'false',
  defaultRetentionDays: parsePositiveInt(process.env.LOCATION_RETENTION_DAYS, 30),
  offlineThresholdMs: parsePositiveInt(process.env.OFFLINE_THRESHOLD_SECONDS, 300) * 1000,
  deviceRateLimitMax: parsePositiveInt(process.env.DEVICE_RATE_LIMIT_MAX, 60),
  deviceRateLimitWindowMs: parsePositiveInt(process.env.DEVICE_RATE_LIMIT_WINDOW_MS, 60000),
  sessionTtlHours: parsePositiveInt(process.env.SESSION_TTL_HOURS, 24),
  cookieName: 'ssd_session',
};
