#ifndef UNIT_TEST_NATIVE

#include <Arduino.h>
#include <Preferences.h>
#include <esp_system.h>

#include "alert_fsm.h"
#include "app_config.h"
#include "battery.h"
#include "button.h"
#include "buzzer.h"
#include "config_store.h"
#include "gps.h"
#include "gsm.h"
#include "hal_interfaces.h"
#include "status_led.h"

namespace {

class ArduinoClock : public IClock {
public:
    uint32_t millis() const override { return ::millis(); }
};

class ArduinoSerialStream : public ISerialStream {
public:
    explicit ArduinoSerialStream(HardwareSerial& port) : port_(port) {}

    int available() override { return port_.available(); }
    int read() override { return port_.read(); }
    size_t writeByte(uint8_t b) override { return port_.write(b); }
    size_t printStr(const char* str) override { return port_.print(str); }

private:
    HardwareSerial& port_;
};

class NvsKvStore : public IKvStore {
public:
    bool begin() {
        return prefs_.begin(AppConfig::NVS_NAMESPACE, false);
    }

    bool getString(const char* key, char* outBuf, size_t outBufSize) const override {
        if (!key || !outBuf || outBufSize == 0) {
            return false;
        }
        // const_cast needed because Preferences::isKey/getString are non-const in ESP32 Arduino core
        Preferences& p = const_cast<Preferences&>(prefs_);
        if (!p.isKey(key)) {
            return false;
        }
        size_t len = p.getString(key, outBuf, outBufSize);
        return len > 0;
    }

    bool putString(const char* key, const char* value) override {
        if (!key || !value) {
            return false;
        }
        return prefs_.putString(key, value) > 0 || value[0] == '\0';
    }

    bool removeKey(const char* key) override {
        if (!key) {
            return false;
        }
        if (!prefs_.isKey(key)) {
            return true;
        }
        return prefs_.remove(key);
    }

private:
    Preferences prefs_;
};

void writeBuzzerPin(bool high) {
    digitalWrite(AppConfig::PIN_BUZZER, high ? HIGH : LOW);
}

void writeStatusLed(bool on) {
    digitalWrite(AppConfig::PIN_STATUS_LED, on ? HIGH : LOW);
}

void writeSerialLine(const char* line) {
    if (line) {
        Serial.println(line);
    }
}

int readBatteryAdc() {
    return analogRead(AppConfig::PIN_BATTERY_ADC);
}

uint32_t hardwareSaltSeed() {
    return esp_random();
}

HardwareSerial gsmSerial(1);
HardwareSerial gpsSerial(2);

ArduinoClock sysClock;
ArduinoSerialStream gsmStream(gsmSerial);
NvsKvStore nvsStore;

PanicButton panicButton(sysClock);
ActiveBuzzer buzzer(sysClock, writeBuzzerPin);
GpsTracker gpsTracker(sysClock);
Sim800Driver gsmDriver(sysClock, gsmStream);
StatusLedReporter statusReporter(sysClock, writeStatusLed, writeSerialLine);
ContactConfigManager contactConfig(nvsStore);
SerialCommandHandler cmdHandler(contactConfig, writeSerialLine, hardwareSaltSeed);
BatteryMonitor batteryMonitor(sysClock, readBatteryAdc);
AlertFsm alertFsm(sysClock, panicButton, gpsTracker, gsmDriver, buzzer, statusReporter, contactConfig);

uint32_t lastReportedFixCount = 0;

}  // namespace

void setup() {
    Serial.begin(AppConfig::USB_SERIAL_BAUD);

    pinMode(AppConfig::PIN_PANIC_BUTTON, INPUT_PULLUP);
    pinMode(AppConfig::PIN_BUZZER, OUTPUT);
    digitalWrite(AppConfig::PIN_BUZZER, LOW);
    pinMode(AppConfig::PIN_STATUS_LED, OUTPUT);
    digitalWrite(AppConfig::PIN_STATUS_LED, LOW);

    if (AppConfig::ENABLE_BATTERY_MONITOR) {
        pinMode(AppConfig::PIN_BATTERY_ADC, INPUT);
        analogReadResolution(12);
    }

    gsmSerial.begin(AppConfig::GSM_UART_BAUD, SERIAL_8N1, AppConfig::PIN_GSM_RX, AppConfig::PIN_GSM_TX);
    gpsSerial.begin(AppConfig::GPS_UART_BAUD, SERIAL_8N1, AppConfig::PIN_GPS_RX, AppConfig::PIN_GPS_TX);

    if (!nvsStore.begin()) {
        Serial.println("[ERROR] Failed to initialize NVS Preferences");
    }
    contactConfig.load();

    Serial.println("=== Wearable Student Safety Device ===");
    Serial.println("Type HELP for contact & PIN configuration commands.");
    if (!contactConfig.hasPin()) {
        Serial.println("[SETUP] No PIN configured. Run: SETPIN <4-12 digit PIN>");
    }
    statusReporter.reportStatus(DeviceStatus::READY, "Monitoring panic button");
}

void loop() {
    while (Serial.available() > 0) {
        cmdHandler.feedChar(static_cast<char>(Serial.read()));
    }

    while (gpsSerial.available() > 0) {
        gpsTracker.feedChar(static_cast<char>(gpsSerial.read()));
    }

    if (gpsTracker.getFixCount() != lastReportedFixCount) {
        lastReportedFixCount = gpsTracker.getFixCount();
        const GpsFix fix = gpsTracker.getLastKnownFix();
        if (fix.valid) {
            Serial.printf("[GPS] FIX lat=%.6f lon=%.6f sats=%u\n",
                          fix.latitude, fix.longitude, static_cast<unsigned>(fix.satellites));
        }
    }

    const bool rawPressed = (digitalRead(AppConfig::PIN_PANIC_BUTTON) == LOW);
    panicButton.update(rawPressed);

    gsmDriver.update();
    alertFsm.update();
    buzzer.update();
    statusReporter.update();

    if (alertFsm.state() == AlertState::IDLE) {
        batteryMonitor.update(statusReporter);
    }
}

#endif  // UNIT_TEST_NATIVE
