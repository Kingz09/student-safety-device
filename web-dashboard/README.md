# Student Safety Device — Web Monitoring & Response Dashboard

Live monitoring and emergency response web console for wearable student panic devices (ESP32 wristband/pendant). Built with **Node.js + Express**, **SQLite (`better-sqlite3`)**, **React + Vite + Tailwind CSS**, **Leaflet + OpenStreetMap**, and **Server-Sent Events (SSE)**.

> **Scope (v1):** Web monitoring dashboard only. No native mobile app, live video, or biometric features.

---

## Architecture Plan

### 1. Data Model (SQLite)
- `users`: `id`, `email`, `name`, `role` (`admin` | `security` | `parent`), `password_hash` (scrypt), `is_active`, `created_at`, `updated_at`
- `sessions`: `id`, `user_id`, `token_hash` (SHA-256), `expires_at`, `created_at`
- `students`: `id`, `full_name`, `student_code`, `grade`, `notes`, `created_at`, `updated_at`
- `parent_students`: `(user_id, student_id)` mapping parents strictly to their own child(ren)
- `emergency_contacts`: `id`, `student_id`, `name`, `relationship`, `phone_e164` (max 10 per student), `priority`
- `devices`: `id`, `label`, `student_id`, `token_hash` (SHA-256), `token_prefix`, `battery_pct`, `csq`, `gps_fix`, `firmware_version`, `last_heartbeat_at`, `last_lat`, `last_lng`, `last_location_at`
- `alerts`: `id`, `device_id`, `student_id`, `external_alert_id`, `status` (`ACTIVE` | `ACKNOWLEDGED` | `RESOLVED` | `FALSE_ALARM` | `CANCELLED`), `triggered_at`, `latitude`, `longitude`, `gps_fix`, `acknowledged_at`, `acknowledged_by`, `resolved_at`, `resolved_by`, `cancelled_at`, `response_time_sec`
- `location_history`: `id`, `device_id`, `student_id`, `alert_id`, `latitude`, `longitude`, `gps_fix`, `recorded_at` (auto-purged after `location_retention_days`, default 30)
- `alert_sms_deliveries`: `id`, `alert_id`, `contact_id`, `contact_name`, `phone_masked`, `status` (`sent` | `failed` | `retrying`), `retry_count`
- `alert_events`: immutable timeline of `TRIGGERED`, `STATUS_CHANGE`, `NOTE`, and `CANCELLED` events
- `audit_logs`: every login attempt (`LOGIN_SUCCESS` / `LOGIN_FAILED`), logout, location view, CSV export, and admin mutation
- `settings`: `location_retention_days` (default `30`)

### 2. Screens
1. **Live Console (default)**: Leaflet OpenStreetMap view with color-coded device pins (`normal`, `alert_active`, `alert_acknowledged`, `offline`), newest-first active alerts panel, audible Web Audio chime + Browser Notification while unacknowledged, and click-to-center **Incident Panel** (student, device, trigger time, Google Maps link, 15-min GPS trail, SMS delivery statuses, status workflow, and staff notes).
2. **Devices**: One row per device with student, online/offline status (5-minute heartbeat rule), battery %, GSM signal strength (CSQ), GPS fix, firmware version, and Admin device provisioning / token rotation.
3. **Students & Contacts**: Student creation/device assignment and up to 10 E.164 emergency contacts per student, with masked numbers (`***4821`) for non-admin roles.
4. **Alert History**: Filter by date range, student, device, and status; shows trigger-to-acknowledgment response time; exports filtered rows to CSV.
5. **Admin & Audit** (Admin only): User management, parent-student linking, location retention setting, and audit log viewer.
6. **Privacy Notice**: Explains collected location/telemetry data, role visibility, and live retention period.

### 3. API Endpoints
- **Auth**: `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/me`
- **Privacy**: `GET /api/privacy-notice`
- **Device Contract (`/api/v1`)**:
  - `POST /api/v1/devices/:id/heartbeat`
  - `POST /api/v1/devices/:id/alerts`
  - `POST /api/v1/devices/:id/alerts/:alertId/cancel`
- **Dashboard & Response**:
  - `GET /api/stream` (SSE)
  - `GET /api/console`, `GET /api/devices`, `GET /api/alerts`, `GET /api/alerts/export.csv`, `GET /api/alerts/:id`
  - `PATCH /api/alerts/:id/status`, `POST /api/alerts/:id/notes`
- **Management (Admin/Scoped)**:
  - `GET/POST/PATCH/DELETE /api/students`, `POST/DELETE /api/students/:id/contacts`
  - `POST/PATCH /api/devices`, `GET/POST/PATCH /api/users`
  - `GET/PUT /api/settings/retention`, `GET /api/audit-logs`

---

## Setup & Running Locally

### 1. Configure Environment Variables
Copy `.env.example` to `.env` and adjust passwords, tokens, and test phone numbers as needed (no credentials or phone numbers are hard-coded in source):

```bash
cd web-dashboard
cp .env.example .env
npm install
```

### 2. Seed Demo Data (3 Students, 2 Devices)
```bash
npm run seed
```
This seeds 3 students (`Maya Lin`, `Liam O'Connor`, `Sofia Morales`), 2 linked devices (`DEV-BAND-001`, `DEV-PENDANT-002`), 1 historical resolved alert, and 3 demo user accounts using values from `.env` (or randomly generated dev secrets printed to stdout if unset).

### 3. Run Locally with One Command
- **Development (API + Vite HMR concurrently):**
  ```bash
  npm run dev
  ```
  Open `http://localhost:5173`.
- **Single-server production build & run:**
  ```bash
  npm start
  ```
  This builds the React bundle into `dist/` and serves both the API and UI on `http://127.0.0.1:3001`.

### 4. Run the Device Simulator
In a second terminal (while the server is running):
```bash
npm run simulator
```
Interactive commands: `h` (heartbeat), `a` (trigger panic alert), `c` (cancel last alert), `d` (automated demo sequence), `q` (quit).
Or run the non-interactive automated demo sequence:
```bash
node scripts/simulator.js --demo
```

---

## Device Integration API Contract

All device routes require `Authorization: Bearer <device_token>` (or `X-Device-Token: <device_token>`). Tokens are stored as SHA-256 hashes, unknown devices/invalid tokens return `401`, and requests are rate-limited per device (`429`). All timestamps must be UTC ISO-8601.

### `POST /api/v1/devices/:id/heartbeat`
```json
{
  "batteryLevel": 88,
  "signalStrengthCsq": 24,
  "gpsFix": true,
  "firmwareVersion": "fw-1.4.2",
  "latitude": 37.7793,
  "longitude": -122.4193,
  "recordedAt": "2026-12-02T15:30:00.000Z"
}
```
(`latitude`, `longitude`, and `recordedAt` are optional.)

### `POST /api/v1/devices/:id/alerts`
```json
{
  "clientAlertId": "esp-1733153400",
  "triggerTime": "2026-12-02T15:31:00.000Z",
  "latitude": 37.7793,
  "longitude": -122.4193,
  "gpsFix": true,
  "deliveryResults": [
    { "contactName": "Elena Lin", "phoneMasked": "***4821", "status": "sent", "retryCount": 0 },
    { "contactName": "David Lin", "phoneMasked": "***9314", "status": "retrying", "retryCount": 2 }
  ]
}
```
Response (`201 Created`): `{ "ok": true, "alertId": 12, "deviceId": "DEV-BAND-001", "status": "ACTIVE", "triggeredAt": "..." }`.

### `POST /api/v1/devices/:id/alerts/:alertId/cancel`
`:alertId` accepts either the numeric server `alertId` or the device's `clientAlertId`.
```json
{
  "cancelledAt": "2026-12-02T15:31:20.000Z",
  "reason": "Long press cancel"
}
```

---

## Deployment (Docker)

Production mode requires HTTPS (`req.secure` or `X-Forwarded-Proto: https` from your reverse proxy/load balancer).

```bash
docker build -t student-safety-dashboard .
docker run -d \
  -p 3001:3001 \
  -v safety_data:/data \
  -e NODE_ENV=production \
  -e TRUST_PROXY=true \
  -e LOCATION_RETENTION_DAYS=30 \
  student-safety-dashboard
```
*(Only set `ALLOW_INSECURE_HTTP=true` for isolated local HTTP container testing without a TLS proxy.)*

---

## Automated Tests & Verification Scope

Run the automated test suite:
```bash
npm test
```

### Verified by Automated Tests (`tests/api.test.js`)
- Device API authentication, payload validation, rate limiting, and alert cancellation.
- Role-based access control (`admin`, `security`, `parent`) and parent child-isolation.
- Phone number E.164 validation, 10-contact limit, and masking for non-admin roles.
- Alert status workflow (`ACTIVE -> ACKNOWLEDGED -> RESOLVED / FALSE_ALARM`), response time computation, staff notes, and CSV export.
- 5-minute offline detection logic, 30-day location history purge, production HTTPS enforcement, and phone redaction in logs.

### Requires Physical / Manual Verification
- Real ESP32 hardware over cellular/Wi-Fi, SIM800L GSM AT commands, NEO-6M GPS acquisition outdoors, and live SMS carrier delivery cannot be tested without physical hardware and SIM cards. See [TEST_PLAN.md](./TEST_PLAN.md) for manual browser/dashboard checks.

---

## Assumptions
1. **Transport to Dashboard:** The wearable firmware (or an intermediate cellular/MQTT-to-HTTP gateway) posts HTTPS JSON requests to `/api/v1/devices/:id/...`, while direct guardian SMS alerts are still sent by the wearable's GSM module and reported in `deliveryResults`.
2. **One-to-One Device Assignment:** One physical wearable device is assigned to at most one student at a time (`devices.student_id` is unique).
3. **Contact Visibility:** Only `admin` receives full E.164 phone numbers in the Students & Contacts management view; `security` and `parent` roles receive masked phone numbers (`***4821`).
4. **Audio & Browser Notifications:** Modern browsers block autoplay audio until a user clicks on the page (e.g., signing in or clicking "Alarm Sound On"), and require explicit permission for Desktop Notifications.
5. **Single-Instance SSE:** Real-time SSE uses an in-memory connection hub, suitable for a single-node SQLite deployment.
