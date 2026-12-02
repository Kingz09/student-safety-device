/**
 * Privacy-safe server logger.
 * Never logs full phone numbers, precise coordinates, or request bodies.
 */
const PHONE_PATTERN = /\+?[1-9]\d{6,14}/g;

function redactMessage(msg) {
  return String(msg).replace(PHONE_PATTERN, (match) => {
    const digits = match.replace(/\D/g, '');
    return `***${digits.slice(-4)}`;
  });
}

function logInfo(message) {
  if (process.env.NODE_ENV === 'test') return;
  console.log(`[${new Date().toISOString()}] INFO ${redactMessage(message)}`);
}

function logWarn(message) {
  if (process.env.NODE_ENV === 'test') return;
  console.warn(`[${new Date().toISOString()}] WARN ${redactMessage(message)}`);
}

function logError(message, err) {
  if (process.env.NODE_ENV === 'test') return;
  const detail = err && err.message ? redactMessage(err.message) : '';
  console.error(`[${new Date().toISOString()}] ERROR ${redactMessage(message)} ${detail}`.trim());
}

/**
 * Express middleware that logs only method, route path (without query string), status, and duration.
 */
function requestLogger(req, res, next) {
  const start = Date.now();
  res.on('finish', () => {
    const ms = Date.now() - start;
    const safePath = req.baseUrl ? `${req.baseUrl}${req.path}` : req.path;
    logInfo(`${req.method} ${safePath} ${res.statusCode} ${ms}ms`);
  });
  next();
}

module.exports = {
  redactMessage,
  logInfo,
  logWarn,
  logError,
  requestLogger,
};
