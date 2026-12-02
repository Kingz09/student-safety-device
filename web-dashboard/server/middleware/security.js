const helmet = require('helmet');
const config = require('../config');

/**
 * Require HTTPS in production unless explicitly overridden for local container testing.
 */
function enforceHttpsInProduction(cfg = config) {
  return (req, res, next) => {
    if (!cfg.isProd || cfg.allowInsecureHttp) {
      return next();
    }
    const forwardedProto = req.headers['x-forwarded-proto'];
    const isHttps = req.secure || forwardedProto === 'https';
    if (!isHttps) {
      return res.status(403).json({
        error: 'HTTPS is required in production',
      });
    }
    next();
  };
}

/**
 * Configure strict security headers with CSP compatible with Leaflet + OSM tiles.
 */
function securityHeaders() {
  return helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'https://*.tile.openstreetmap.org', 'https://tile.openstreetmap.org'],
        connectSrc: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
  });
}

module.exports = {
  enforceHttpsInProduction,
  securityHeaders,
};
