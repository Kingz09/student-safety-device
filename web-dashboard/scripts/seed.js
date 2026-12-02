const crypto = require('crypto');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.resolve(process.cwd(), '.env') });

const config = require('../server/config');
const { createDatabase } = require('../server/db');
const { hashPassword, generateToken, hashToken, maskPhone } = require('../server/utils/crypto');

function envOrRandomPassword(envKey) {
  if (process.env[envKey] && process.env[envKey].length >= 8) {
    return { value: process.env[envKey], generated: false };
  }
  return { value: `Demo-${crypto.randomBytes(6).toString('hex')}!`, generated: true };
}

function envOrRandomToken(envKey) {
  if (process.env[envKey] && process.env[envKey].length >= 12) {
    return { value: process.env[envKey], generated: false };
  }
  return { value: generateToken(18), generated: true };
}

function envOrSyntheticPhone(envKey) {
  if (process.env[envKey] && /^\+[1-9]\d{6,14}$/.test(process.env[envKey])) {
    return process.env[envKey];
  }
  // Generate a random 555 synthetic test number (never hard-coded)
  const suffix = String(Math.floor(1000 + Math.random() * 9000));
  return `+1555010${suffix}`;
}

function runSeed() {
  const db = createDatabase(config.dbPath);
  const now = new Date();
  const nowIso = now.toISOString();

  const adminEmail = process.env.SEED_ADMIN_EMAIL || 'admin@school.example';
  const securityEmail = process.env.SEED_SECURITY_EMAIL || 'security@school.example';
  const parentEmail = process.env.SEED_PARENT_EMAIL || 'parent@school.example';

  const adminPass = envOrRandomPassword('SEED_ADMIN_PASSWORD');
  const securityPass = envOrRandomPassword('SEED_SECURITY_PASSWORD');
  const parentPass = envOrRandomPassword('SEED_PARENT_PASSWORD');

  const devToken1 = envOrRandomToken('SEED_DEVICE_TOKEN_1');
  const devToken2 = envOrRandomToken('SEED_DEVICE_TOKEN_2');

  const phone1 = envOrSyntheticPhone('SEED_CONTACT_PHONE_1');
  const phone2 = envOrSyntheticPhone('SEED_CONTACT_PHONE_2');
  const phone3 = envOrSyntheticPhone('SEED_CONTACT_PHONE_3');

  const tx = db.transaction(() => {
    // 1. Users
    const upsertUser = db.prepare(`
      INSERT INTO users (email, name, role, password_hash, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, 1, ?, ?)
      ON CONFLICT(email) DO UPDATE SET
        name = excluded.name,
        role = excluded.role,
        password_hash = excluded.password_hash,
        updated_at = excluded.updated_at
    `);

    upsertUser.run(adminEmail, 'Campus Administrator', 'admin', hashPassword(adminPass.value), nowIso, nowIso);
    upsertUser.run(securityEmail, 'Campus Security Desk', 'security', hashPassword(securityPass.value), nowIso, nowIso);
    upsertUser.run(parentEmail, 'Guardian (Maya Lin)', 'parent', hashPassword(parentPass.value), nowIso, nowIso);

    const parentUser = db.prepare(`SELECT id FROM users WHERE email = ?`).get(parentEmail);
    const securityUser = db.prepare(`SELECT id FROM users WHERE email = ?`).get(securityEmail);

    // 2. Three Students
    const upsertStudent = db.prepare(`
      INSERT INTO students (full_name, student_code, grade, notes, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(student_code) DO UPDATE SET
        full_name = excluded.full_name,
        grade = excluded.grade,
        updated_at = excluded.updated_at
    `);

    upsertStudent.run('Maya Lin', 'STU-1001', 'Grade 7', 'Walks home along Oak Ave', nowIso, nowIso);
    upsertStudent.run("Liam O'Connor", 'STU-1002', 'Grade 8', 'After-school robotics club', nowIso, nowIso);
    upsertStudent.run('Sofia Morales', 'STU-1003', 'Grade 6', 'Pending wearable assignment', nowIso, nowIso);

    const s1 = db.prepare(`SELECT id FROM students WHERE student_code = 'STU-1001'`).get();
    const s2 = db.prepare(`SELECT id FROM students WHERE student_code = 'STU-1002'`).get();
    const s3 = db.prepare(`SELECT id FROM students WHERE student_code = 'STU-1003'`).get();

    // Link parent user strictly to Student 1 (Maya Lin)
    db.prepare(`DELETE FROM parent_students WHERE user_id = ?`).run(parentUser.id);
    db.prepare(`INSERT OR IGNORE INTO parent_students (user_id, student_id) VALUES (?, ?)`).run(
      parentUser.id,
      s1.id
    );

    // Emergency contacts (clear and re-seed demo contacts idempotently)
    db.prepare(`DELETE FROM emergency_contacts WHERE student_id IN (?, ?, ?)`).run(s1.id, s2.id, s3.id);
    const insertContact = db.prepare(`
      INSERT INTO emergency_contacts (student_id, name, relationship, phone_e164, priority, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `);
    insertContact.run(s1.id, 'Elena Lin', 'Mother', phone1, 1, nowIso, nowIso);
    insertContact.run(s1.id, 'David Lin', 'Father', phone2, 2, nowIso, nowIso);
    insertContact.run(s2.id, "Claire O'Connor", 'Mother', phone3, 1, nowIso, nowIso);
    insertContact.run(s3.id, 'Carlos Morales', 'Father', phone2, 1, nowIso, nowIso);

    // 3. Two Devices
    const upsertDevice = db.prepare(`
      INSERT INTO devices (
        id, label, student_id, token_hash, token_prefix,
        battery_pct, csq, gps_fix, firmware_version,
        last_heartbeat_at, last_lat, last_lng, last_location_at,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        label = excluded.label,
        student_id = excluded.student_id,
        token_hash = excluded.token_hash,
        token_prefix = excluded.token_prefix,
        battery_pct = excluded.battery_pct,
        csq = excluded.csq,
        gps_fix = excluded.gps_fix,
        firmware_version = excluded.firmware_version,
        last_heartbeat_at = excluded.last_heartbeat_at,
        last_lat = excluded.last_lat,
        last_lng = excluded.last_lng,
        last_location_at = excluded.last_location_at,
        updated_at = excluded.updated_at
    `);

    // Campus demo coordinates (San Francisco Civic / School area)
    const dev1Lat = 37.7793;
    const dev1Lng = -122.4193;
    const dev2Lat = 37.7775;
    const dev2Lng = -122.4158;

    upsertDevice.run(
      'DEV-BAND-001',
      'Wristband #1 (Maya)',
      s1.id,
      hashToken(devToken1.value),
      devToken1.value.slice(0, 6),
      88,
      24,
      1,
      'fw-1.4.2',
      nowIso,
      dev1Lat,
      dev1Lng,
      nowIso,
      nowIso,
      nowIso
    );

    upsertDevice.run(
      'DEV-PENDANT-002',
      'Pendant #2 (Liam)',
      s2.id,
      hashToken(devToken2.value),
      devToken2.value.slice(0, 6),
      64,
      19,
      1,
      'fw-1.4.2',
      nowIso,
      dev2Lat,
      dev2Lng,
      nowIso,
      nowIso,
      nowIso
    );

    // Seed 15-minute breadcrumb history for both devices
    const insertLoc = db.prepare(`
      INSERT INTO location_history (device_id, student_id, alert_id, latitude, longitude, gps_fix, recorded_at)
      VALUES (?, ?, NULL, ?, ?, 1, ?)
    `);
    for (let i = 4; i >= 0; i--) {
      const t = new Date(now.getTime() - i * 3 * 60 * 1000).toISOString();
      insertLoc.run('DEV-BAND-001', s1.id, dev1Lat - i * 0.00025, dev1Lng - i * 0.0002, t);
      insertLoc.run('DEV-PENDANT-002', s2.id, dev2Lat + i * 0.0002, dev2Lng - i * 0.00015, t);
    }

    // Seed 1 historical resolved alert if none exist
    const existingAlerts = db.prepare(`SELECT COUNT(*) AS cnt FROM alerts`).get();
    if (existingAlerts.cnt === 0) {
      const trig = new Date(now.getTime() - 2 * 60 * 60 * 1000);
      const ack = new Date(trig.getTime() + 42 * 1000);
      const resTime = new Date(trig.getTime() + 5 * 60 * 1000);

      const alertRes = db
        .prepare(
          `INSERT INTO alerts (
            device_id, student_id, status, triggered_at, latitude, longitude, gps_fix,
            acknowledged_at, acknowledged_by, resolved_at, resolved_by, response_time_sec,
            created_at, updated_at
          ) VALUES (?, ?, 'RESOLVED', ?, ?, ?, 1, ?, ?, ?, ?, 42, ?, ?)`
        )
        .run(
          'DEV-PENDANT-002',
          s2.id,
          trig.toISOString(),
          dev2Lat,
          dev2Lng,
          ack.toISOString(),
          securityUser.id,
          resTime.toISOString(),
          securityUser.id,
          trig.toISOString(),
          resTime.toISOString()
        );

      const alertId = Number(alertRes.lastInsertRowid);
      db.prepare(
        `INSERT INTO alert_sms_deliveries (alert_id, contact_name, phone_masked, status, retry_count, updated_at)
         VALUES (?, ?, ?, 'sent', 0, ?)`
      ).run(alertId, "Claire O'Connor", maskPhone(phone3), trig.toISOString());

      db.prepare(
        `INSERT INTO alert_events (alert_id, actor_type, actor_name, event_type, to_status, note, created_at)
         VALUES (?, 'device', 'DEV-PENDANT-002', 'TRIGGERED', 'ACTIVE', 'Demo historical drill alert', ?)`
      ).run(alertId, trig.toISOString());

      db.prepare(
        `INSERT INTO alert_events (alert_id, actor_type, actor_user_id, actor_name, event_type, from_status, to_status, note, created_at)
         VALUES (?, 'user', ?, 'Campus Security Desk', 'STATUS_CHANGE', 'ACTIVE', 'RESOLVED', 'Verified safe in library', ?)`
      ).run(alertId, securityUser.id, resTime.toISOString());
    }
  });

  tx();
  db.close();

  console.log('Seed complete: 3 students (STU-1001, STU-1002, STU-1003), 2 devices (DEV-BAND-001, DEV-PENDANT-002).');
  console.log('Demo Users:');
  console.log(`  Admin    : ${adminEmail} | password: ${adminPass.value}`);
  console.log(`  Security : ${securityEmail} | password: ${securityPass.value}`);
  console.log(`  Parent   : ${parentEmail} | password: ${parentPass.value} (linked to Maya Lin)`);
  console.log('Device Tokens (use with simulator):');
  console.log(`  DEV-BAND-001    : ${devToken1.value}`);
  console.log(`  DEV-PENDANT-002 : ${devToken2.value}`);
  console.log(`Masked contact suffixes seeded: ${maskPhone(phone1)}, ${maskPhone(phone2)}, ${maskPhone(phone3)}`);
}

runSeed();
