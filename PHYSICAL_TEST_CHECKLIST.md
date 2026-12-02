# Physical Hardware Test Checklist

Run all tests on assembled hardware with a multimeter, USB serial monitor (`115200` baud), active SIM card with SMS credit, and Li-ion battery connected.

**Device / Firmware Build ID:** ______________________ &nbsp;&nbsp; **Hardware Revision:** ______________________

| # | Test Area | Procedure | Expected Behavior | Result (`Pass` / `Fail`) | Observed Result / Measurements | Tester & Date |
|---|---|---|---|---|---|---|
| 1 | **Power Rails & Pre-Flight** | Power on without SIM800L TX burst; measure ESP32 `3.3V` rail and SIM800L `VCC` (`3.4–4.4V`). | ESP32 at `3.3V ± 3%`; SIM800L within `3.4–4.4V`; no overheating. | | | |
| 2 | **USB Serial PIN & Contact Setup** | Connect USB serial (`115200`). Run `STATUS`, `SETPIN <pin>`, `ADD <pin> <num>` for up to 10 contacts, `LIST <pin>`, then power-cycle and run `LIST <pin>`. | `ADD` rejected before `SETPIN` or with wrong PIN; up to 10 contacts persist in NVS across power cycle. | | | |
| 3 | **Short Press Rejection** | Press panic button for `~0.3 s` and `~1.0 s` (< `1.5 s`). | Device stays in `IDLE`; buzzer stays silent; no SMS sent. | | | |
| 4 | **Long Press Activation** | Press and hold panic button for `~1.5 s`. | Buzzer starts immediately; status LED/serial indicates `ACTIVATING` -> `ACQUIRING_GPS`. | | | |
| 5 | **GPS Fix Outdoors** | Trigger long press outdoors with clear sky view. | NEO-6M acquires fix within `30 s`; serial logs `[STATUS:GPS_FIX_ACQUIRED]`; SMS includes `Latitude`, `Longitude`, and Google Maps link. | | | |
| 6 | **GPS Fix Indoors (Timeout & Fallback)** | Trigger long press indoors with blocked sky (a) before any fix, and (b) after a prior outdoor fix exists in memory. | Waits `30 s`, then sends SMS with `Location: unavailable (no GPS fix)` (plus `Time since last fix:` when prior fix exists). | | | |
| 7 | **SMS Delivery to All Contacts** | Configure multiple valid contacts (up to 10) and trigger alert. | Each contact receives exact emergency SMS format; serial logs `+CMGS` confirmation for each contact. | | | |
| 8 | **Retry After Signal Loss** | Remove GSM antenna / shield SIM800L (or test in dead zone), trigger alert, then restore signal mid-retry. | Serial logs `[STATUS:ERROR_NO_SIGNAL]` during `AT+CREG?` failures; retries delivery up to 3 attempts per failed contact and logs each result. | | | |
| 9 | **Buzzer Cancel & Follow-up SMS** | After alert reaches `ALERTED`, hold panic button for `~1.5 s` before `60 s` elapses. | Buzzer stops immediately; device enters `CANCELLED` and sends `"Alert cancelled..."` follow-up SMS to every contact. | | | |
| 10 | **Buzzer 60 s Auto-Timeout** | Trigger alert and do NOT press button after `ALERTED` begins. | Buzzer continues sounding for `60 s` in `ALERTED`, then stops automatically and returns to `IDLE`. | | | |
| 11 | **Battery Brownout Test** | Run on single-cell Li-ion near low-voltage threshold (`~3.5 V`); trigger full alert (buzzer + GPS + SIM800L TX burst) while watching ESP32 `3.3V` rail / serial for brownout resets. | ESP32 does not reset (`Brownout detector was triggered` must NOT appear); bulk capacitor sustains SIM800L TX burst; low-battery warning logs below `3.45 V`. | | | |
| 12 | **Button Noise / Bounce Check** | Rapidly tap button 10 times (`< 100 ms` taps) and wiggle cable. | Zero false alerts triggered. | | | |
