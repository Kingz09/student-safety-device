# Wearable Student Safety Device (ESP32 Firmware)

ESP32 firmware and host-side unit test suite for a wearable student panic button that acquires a GPS position and dispatches SMS emergency alerts to up to 10 registered contacts while sounding an attention-drawing buzzer.

**Scope (v1):** SMS + GPS panic alerts only (no live video, no biometric authentication, no mobile app).

---

## Architecture & Module Layout

```text
student-safety-device/
├── platformio.ini                # PlatformIO config (esp32dev + native unit test env)
├── include/
│   ├── app_config.h              # Single source of truth for all GPIO pins, bauds, timeouts
│   ├── hal_interfaces.h          # Hardware abstraction interfaces for mocking & testing
│   ├── button.h                  # Debounced long-press panic button
│   ├── buzzer.h                  # Non-blocking pulsed active buzzer controller
│   ├── gps.h                     # NMEA 0183 GGA/RMC parser & last-known-fix tracker
│   ├── sms_builder.h             # Emergency & cancellation SMS formatter
│   ├── gsm.h                     # Non-blocking SIM800L AT command driver (AT+CREG?, AT+CMGS)
│   ├── config_store.h            # NVS contact storage (max 10) + PIN-protected serial CLI
│   ├── status_led.h              # Non-blocking status LED patterns & serial log reporter
│   └── battery.h                 # Optional ADC battery voltage-divider monitor
├── src/
│   ├── main.cpp                  # ESP32 hardware bindings & non-blocking loop()
│   ├── button.cpp
│   ├── buzzer.cpp
│   ├── gps.cpp
│   ├── sms_builder.cpp
│   ├── gsm.cpp
│   ├── config_store.cpp
│   ├── status_led.cpp
│   └── battery.cpp
├── test/test_native/
│   └── test_main.cpp             # Host-side unit tests (Unity-compatible, mocked GPS & GSM)
├── PHYSICAL_TEST_CHECKLIST.md    # Printable bench & field verification checklist
└── README.md
```

### Alert State Machine

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> ACTIVATING : Long press (~1.5 s)
    ACTIVATING --> ACQUIRING_GPS : Start buzzer
    ACQUIRING_GPS --> SENDING : Fresh GPS fix OR 30 s timeout
    ACQUIRING_GPS --> IDLE : Long press cancel (before any SMS sent)
    SENDING --> ALERTED : All contacts attempted OR CREG retries exhausted
    SENDING --> CANCELLED : Long press cancel (if >= 1 SMS already sent)
    ALERTED --> IDLE : 60 s buzzer timeout
    ALERTED --> CANCELLED : Long press cancel (stop buzzer)
    CANCELLED --> IDLE : Follow-up "Alert cancelled" SMS loop complete
```

All operations (`button`, `gps`, `gsm`, `buzzer`, `status_led`, `battery`) run cooperatively in `loop()` without `delay()` loops, keeping button cancellation and buzzer pulsing responsive during cellular transactions.

---

## Wiring Table (ESP32 DevKit v1)

All pin definitions live in [`include/app_config.h`](include/app_config.h).

| Subsystem | Signal / Pin | ESP32 GPIO | Electrical Notes |
|---|---|---|---|
| **Panic Button** | Switch Terminal A | `GPIO 32` | Uses internal `INPUT_PULLUP` (GPIOs 34–39 lack internal pull-ups). Active LOW. |
| **Panic Button** | Switch Terminal B | `GND` | Momentary normally-open switch. |
| **Active Buzzer** | Transistor Base (via 1 kΩ resistor) | `GPIO 25` | Drive active buzzer via NPN (e.g., 2N2222 / S8050) or logic-level N-MOSFET; flyback diode across buzzer optional for piezo, recommended for magnetic active buzzers. |
| **Status LED** | Anode (or onboard LED) | `GPIO 2` | Active HIGH (`LED_BUILTIN` on most ESP32 DevKit v1 boards; add 220–330 Ω resistor if external). |
| **SIM800L GSM** | `SIM800L TXD` -> ESP32 RX1 | `GPIO 26` | Hardware UART1 RX. |
| **SIM800L GSM** | `SIM800L RXD` <- ESP32 TX1 | `GPIO 27` | **Important:** SIM800L serial I/O is ~2.8 V nominal; use a resistive divider (e.g., 1 kΩ + 2 kΩ) or bidirectional level shifter on ESP32 TX -> SIM800L RX. |
| **NEO-6M GPS** | `GPS TX` -> ESP32 RX2 | `GPIO 16` | Hardware UART2 RX (3.3 V logic). |
| **NEO-6M GPS** | `GPS RX` <- ESP32 TX2 | `GPIO 17` | Hardware UART2 TX (3.3 V logic). |
| **Battery Monitor (Optional)** | Voltage Divider Midpoint | `GPIO 34` | `ADC1_CH6` input-only. Use 100 kΩ (BAT+ to GPIO 34) + 100 kΩ (GPIO 34 to GND) + 100 nF filter cap. |

---

## Power Supply Notes

1. **Separate High-Current Rail for SIM800L:**
   - The SIM800L requires **3.4 V to 4.4 V** (typical **3.8–4.2 V**) and draws **~2 A peak bursts** during GSM transmission.
   - **Never** power the SIM800L from the ESP32's onboard 3.3 V regulator—doing so will cause voltage sag and ESP32 brownout resets.
2. **Bulk Decoupling Capacitor:**
   - Solder a **1000 µF to 2200 µF low-ESR electrolytic capacitor** plus a **100 nF ceramic capacitor** directly across the SIM800L `VCC` and `GND` pins (short leads) to absorb 2 A TDMA transmit bursts.
3. **Single-Cell Li-ion + Charging:**
   - A 1S Li-ion cell (3.0–4.2 V) with a protection + charging module (e.g., TP4056 with DW01A protection, or higher-current BMS) can feed the SIM800L directly when charged (3.6–4.2 V) and feed the ESP32 `VIN/5V` via a boost converter or low-dropout 3.3 V regulator (`ESP32` rail isolated from SIM800L sag by a Schottky diode + bulk capacitance, or separate DC-DC converter).
   - Connect all grounds (**Li-ion GND**, **ESP32 GND**, **SIM800L GND**, **NEO-6M GND**) to a single common star ground.

---

## Setup & Flashing Instructions

### 1. Build & Flash with PlatformIO
1. Install [PlatformIO Core (CLI)](https://platformio.org/install/cli) or the PlatformIO IDE extension in VS Code.
2. Connect the ESP32 via USB and flash from the project root:
   ```bash
   pio run -e esp32dev -t upload
   pio device monitor -b 115200
   ```

### 2. First-Time PIN & Emergency Contact Configuration (USB Serial @ 115200 baud)
No phone numbers or PINs are hardcoded in firmware. On first boot, configure a 4–12 digit PIN before managing contacts:

```text
HELP
SETPIN 4829
ADD 4829 +15551234567
ADD 4829 +15559876543
LIST 4829
STATUS
```

Available commands:
- `SETPIN <new_pin>` — Set initial PIN (when unset)
- `SETPIN <old_pin> <new_pin>` — Change existing PIN
- `ADD <pin> <phone>` — Store contact (up to 10 numbers, digits with optional leading `+`)
- `REMOVE <pin> <phone|index>` — Delete by phone number or 1-based list index
- `LIST <pin>` — Display stored contacts
- `CLEAR <pin>` — Erase all stored contacts
- `STATUS` — Show whether PIN is set and current contact count

### 3. Local Web Dashboard & Real-Time Location Monitor (Optional)
Run the local dashboard launcher to serve both the laptop dashboard (`http://localhost:3000/`) and the HTTPS phone tracker (`https://<LAN-IP>:3443/mobile`):

```bash
pip install -r dashboard/requirements.txt
python -m dashboard.run
```

---

## Running Host-Side Unit Tests

The host-side test suite in [`test/test_native/test_main.cpp`](test/test_native/test_main.cpp) mocks the clock, GPS, GSM UART/driver, buzzer, status reporter, and NVS key-value store:

- **With PlatformIO + native C++ toolchain:**
  ```bash
  pio test -e native
  ```
- **Standalone with `g++` (C++17):**
  ```bash
  g++ -std=c++17 -Wall -Wextra -DUNIT_TEST_NATIVE -Iinclude \
      src/button.cpp src/buzzer.cpp src/gps.cpp src/sms_builder.cpp \
      src/gsm.cpp src/config_store.cpp src/status_led.cpp src/battery.cpp \
      src/alert_fsm.cpp test/test_native/test_main.cpp -o test_runner
  ./test_runner
  ```

### Verification Scope (Unit Tests vs. Physical Hardware)
- **Covered by host-side unit tests (with mocks):** NMEA `$GPGGA`/`$GNRMC` parsing & checksum rejection, coordinate formatting, exact SMS payload construction (fresh fix, no fix, no fix + age of previous fix, cancellation), button debounce & 1.5 s long-press detection, SIM800L AT command state machine against scripted UART responses, PIN-protected NVS contact store logic, and full `AlertFsm` transitions/retries/timeouts.
- **Requires physical hardware testing (cannot be verified on host):** Actual NEO-6M cold/warm lock sensitivity indoors vs. outdoors, SIM800L RF registration & carrier SMS delivery, 2 A transmit-burst brownout behavior on a Li-ion battery, transistor-driven buzzer audibility, ESP32 NVS flash persistence across power cycles, and physical switch feel/bounce. Use [`PHYSICAL_TEST_CHECKLIST.md`](PHYSICAL_TEST_CHECKLIST.md).

---

## Assumptions Made

1. **Initial PIN provisioning:** Because no PIN or credential may be hardcoded, the device boots in an unconfigured-PIN state and requires `SETPIN <pin>` over USB Serial once before `ADD`/`REMOVE`/`LIST`/`CLEAR` are permitted. The PIN is persisted as a salted 64-bit FNV-1a hash in ESP32 NVS.
2. **Pin assignments:** Standard safe ESP32 DevKit v1 GPIOs were chosen (`32` button, `25` buzzer, `2` LED, `26/27` SIM800L, `16/17` NEO-6M, `34` battery ADC) to avoid flash pins (`6–11`) and input-only pull-up limitations (`34–39`).
3. **NMEA talker prefixes:** Both GPS (`$GP...`) and multi-GNSS (`$GN...`, `$GL...`) GGA and RMC sentences are accepted, as modern u-blox/NEO modules frequently emit `$GNGGA`/`$GNRMC`.
4. **SMS encoding & length:** Standard GSM-7 plain text via `AT+CMGF=1`. Phone numbers are validated as optional `+` followed by 7–23 digits.
5. **Cancellation timing:** Pressing and holding the panic button for 1.5 s during `ALERTED` stops the buzzer and sends `"Alert cancelled: The student has cancelled the previous panic alert."` to each stored contact. Cancelling during `ACQUIRING_GPS` (before any SMS is sent) stops the buzzer and returns to `IDLE` without sending unnecessary cancellation texts.
6. **60-second buzzer window:** Measured from entry into `ALERTED` (after SMS dispatch completes) while the buzzer also sounds throughout `ACQUIRING_GPS` and `SENDING`.
7. **Retry bounds:** `AT+CREG?` retries up to 5 times (2 s apart) before logging a no-signal error and entering `ALERTED` so the local buzzer still sounds; each contact receives up to 3 total `AT+CMGS` attempts.
