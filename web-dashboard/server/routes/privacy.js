const express = require('express');
const config = require('../config');
const { getRetentionDays } = require('../services/auditAndRetention');

function createPrivacyRouter(db) {
  const router = express.Router();

  router.get('/privacy-notice', (req, res) => {
    const retentionDays = getRetentionDays(db, config.defaultRetentionDays);
    res.json({
      retentionDays,
      offlineThresholdSeconds: Math.round(config.offlineThresholdMs / 1000),
      dataCollected: [
        'GPS latitude, longitude, and fix status transmitted during panic alerts and device telemetry updates.',
        'Device health telemetry: battery percentage, GSM signal strength (CSQ), firmware version, and last heartbeat timestamp.',
        'SMS delivery status metadata (sent, failed, retrying, retry count) and masked phone suffixes (e.g. ***4821).',
        'Incident workflow logs (acknowledgment, resolution, false-alarm tags, staff notes) and user audit access logs.',
      ],
      accessControl: [
        'School Administrators: manage students, devices, emergency contacts, users, retention settings, and audit logs.',
        'School Security Staff: monitor all live device states and active alerts, view coordinates, and manage incident responses.',
        'Parents and Guardians: restricted strictly to their own linked child(ren), seeing only their child’s device status, alerts, and location.',
      ],
    });
  });

  return router;
}

module.exports = { createPrivacyRouter };
