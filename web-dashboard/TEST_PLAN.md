# Manual Test Plan — Student Safety Dashboard

Perform these manual checks after running `npm run seed` and `npm run dev` (or `npm start`):

1. **Real-Time Alert Arrival (< 3 seconds)**
   - Sign in as the seeded `security` user in the browser (`http://localhost:5173`) and remain on **Live Console**.
   - Click anywhere on the page (or click **Enable Browser Alerts**) so browser audio & notifications are permitted.
   - Run `npm run simulator` and press `a` to trigger a panic alert.
   - **Expected:** Within 1–3 seconds (without refreshing the page), the new alert appears at the top of the **Active Alerts** side panel, the device marker on the Leaflet map turns pulsing red, the alarm sound plays, and a browser notification appears.

2. **Sound & Notification Persistence Until Acknowledged**
   - Wait 5–10 seconds without acknowledging the alert.
   - **Expected:** The alarm chime continues repeating every ~3.5 seconds while the alert status is `ACTIVE`.
   - Click the alert card in the side panel: confirm the map centers on the alert's coordinates and the **Incident Panel** opens showing student name, device ID, local trigger time, coordinates + Google Maps link, 15-minute trail, and SMS delivery status/retry counts.
   - Click **Acknowledge**.
   - **Expected:** Alarm sound stops, marker turns amber (`alert_acknowledged`), and the acknowledgment actor/timestamp appear in the incident timeline.

3. **Role Restrictions Hold**
   - Sign out and sign in as the seeded `parent` user (`parent@school.example`).
   - **Expected:**
     - Only Maya Lin's device (`DEV-BAND-001`) and her alerts appear on the map, Devices screen, Students screen, and Alert History.
     - Liam O'Connor (`DEV-PENDANT-002`) and Sofia Morales are not visible.
     - Emergency contact phone numbers are masked (e.g. `***4821`).
     - No Acknowledge/Resolve/False Alarm buttons or Admin tab are shown.
   - Sign out and sign in as `security`.
   - **Expected:** All devices and students are visible, phone numbers remain masked, and Admin & Audit tab is hidden.

4. **Offline Detection (5-Minute Rule)**
   - Stop the simulator (`q`) and wait > 5 minutes (or check with a freshly seeded device whose `last_heartbeat_at` is > 5 minutes old).
   - **Expected:** Within 30 seconds of crossing the 5-minute threshold, the device status badge updates to **Offline** on the Devices screen and its map pin turns slate gray (unless an alert is active/acknowledged).

5. **Alert History Filters & CSV Export Match Screen**
   - Open **Alert History**, apply a status filter (e.g. `RESOLVED`) and date range.
   - Note the rows, statuses, response times, and timestamps on screen.
   - Click **Export CSV** and open the downloaded `alert-history.csv`.
   - **Expected:** The exported rows match the filtered records displayed on screen, including calculated response times (in seconds) and Google Maps URLs.
