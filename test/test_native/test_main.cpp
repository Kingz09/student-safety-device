#if defined(__has_include)
#  if __has_include(<unity.h>)
#    define USE_UNITY_FRAMEWORK 1
#    include <unity.h>
#  endif
#endif

#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <string>
#include <vector>
#include <map>

#include "alert_fsm.h"
#include "app_config.h"
#include "battery.h"
#include "button.h"
#include "buzzer.h"
#include "config_store.h"
#include "gps.h"
#include "gsm.h"
#include "hal_interfaces.h"
#include "sms_builder.h"
#include "status_led.h"

#ifndef USE_UNITY_FRAMEWORK
// Minimal Unity-compatible fallback harness when compiling standalone with g++/clang++
static int gTestsRun = 0;
static int gTestsFailed = 0;
static bool gCurrentFailed = false;

#define TEST_FAIL_MESSAGE(msg) do { \
    printf("  FAIL (%s:%d): %s\n", __FILE__, __LINE__, (msg)); \
    gCurrentFailed = true; \
    return; \
} while (0)

#define TEST_ASSERT_TRUE(cond) do { \
    if (!(cond)) { TEST_FAIL_MESSAGE(#cond " was false"); } \
} while (0)

#define TEST_ASSERT_FALSE(cond) do { \
    if ((cond)) { TEST_FAIL_MESSAGE(#cond " was true"); } \
} while (0)

#define TEST_ASSERT_EQUAL_INT(expected, actual) do { \
    long long _e = static_cast<long long>(expected); \
    long long _a = static_cast<long long>(actual); \
    if (_e != _a) { \
        printf("  FAIL (%s:%d): expected %lld, got %lld\n", __FILE__, __LINE__, _e, _a); \
        gCurrentFailed = true; \
        return; \
    } \
} while (0)

#define TEST_ASSERT_EQUAL_UINT32(expected, actual) TEST_ASSERT_EQUAL_INT(expected, actual)

#define TEST_ASSERT_EQUAL_STRING(expected, actual) do { \
    if (strcmp((expected), (actual)) != 0) { \
        printf("  FAIL (%s:%d): expected \"%s\", got \"%s\"\n", __FILE__, __LINE__, (expected), (actual)); \
        gCurrentFailed = true; \
        return; \
    } \
} while (0)

#define TEST_ASSERT_DOUBLE_WITHIN(delta, expected, actual) do { \
    double _d = fabs(static_cast<double>(expected) - static_cast<double>(actual)); \
    if (_d > static_cast<double>(delta)) { \
        printf("  FAIL (%s:%d): expected %.6f +/- %.6f, got %.6f\n", \
               __FILE__, __LINE__, static_cast<double>(expected), \
               static_cast<double>(delta), static_cast<double>(actual)); \
        gCurrentFailed = true; \
        return; \
    } \
} while (0)

#define TEST_ASSERT_NOT_NULL(ptr) TEST_ASSERT_TRUE((ptr) != nullptr)

#define UNITY_BEGIN() (gTestsRun = 0, gTestsFailed = 0, 0)
#define RUN_TEST(fn) do { \
    gCurrentFailed = false; \
    ++gTestsRun; \
    setUp(); \
    fn(); \
    tearDown(); \
    if (gCurrentFailed) { \
        ++gTestsFailed; \
        printf("[FAIL] %s\n", #fn); \
    } else { \
        printf("[PASS] %s\n", #fn); \
    } \
} while (0)
#define UNITY_END() (printf("\nSummary: %d run, %d failed\n", gTestsRun, gTestsFailed), gTestsFailed)
#endif  // !USE_UNITY_FRAMEWORK

// ============================================================================
// Test Mocks
// ============================================================================

class FakeClock : public IClock {
public:
    uint32_t nowMs = 0;
    uint32_t millis() const override { return nowMs; }
    void advance(uint32_t deltaMs) { nowMs += deltaMs; }
};

class MockGps : public IGpsDriver {
public:
    bool currentFix = false;
    bool lastKnown = false;
    GpsFix fix{};
    uint32_t fixes = 0;

    void setFix(double lat, double lon, uint32_t tsMs) {
        currentFix = true;
        lastKnown = true;
        fix.valid = true;
        fix.latitude = lat;
        fix.longitude = lon;
        fix.fixTimestampMs = tsMs;
        ++fixes;
    }

    void update() override {}
    bool hasCurrentFix() const override { return currentFix; }
    bool hasLastKnownFix() const override { return lastKnown; }
    GpsFix getLastKnownFix() const override { return fix; }
    uint32_t getFixCount() const override { return fixes; }
};

struct SentSmsRecord {
    std::string phone;
    std::string body;
};

class MockGsm : public IGsmDriver {
public:
    // Scripted results consumed in sequence; defaults to success when empty
    std::vector<bool> cregResults;
    std::vector<bool> smsResults;

    int cregCalls = 0;
    int smsCalls = 0;
    std::vector<SentSmsRecord> sentMessages;

    bool opActive = false;
    bool isCreg = false;
    GsmOpStatus status = GsmOpStatus::IDLE;
    bool registered = false;
    std::string pendingPhone;
    std::string pendingBody;
    std::string errorStr;

    void update() override {}

    bool startNetworkCheck() override {
        ++cregCalls;
        isCreg = true;
        opActive = true;
        status = GsmOpStatus::IN_PROGRESS;
        return true;
    }

    GsmOpStatus pollNetworkCheck() override {
        if (!opActive || !isCreg) return status;
        bool ok = true;
        if (!cregResults.empty()) {
            ok = cregResults.front();
            cregResults.erase(cregResults.begin());
        }
        opActive = false;
        registered = ok;
        status = ok ? GsmOpStatus::SUCCEEDED : GsmOpStatus::FAILED;
        if (!ok) errorStr = "No signal";
        return status;
    }

    bool isNetworkRegistered() const override { return registered; }

    bool startSendSms(const char* phoneNumber, const char* message) override {
        ++smsCalls;
        isCreg = false;
        opActive = true;
        status = GsmOpStatus::IN_PROGRESS;
        pendingPhone = phoneNumber ? phoneNumber : "";
        pendingBody = message ? message : "";
        return true;
    }

    GsmOpStatus pollSendSms() override {
        if (!opActive || isCreg) return status;
        bool ok = true;
        if (!smsResults.empty()) {
            ok = smsResults.front();
            smsResults.erase(smsResults.begin());
        }
        opActive = false;
        if (ok) {
            sentMessages.push_back({pendingPhone, pendingBody});
            status = GsmOpStatus::SUCCEEDED;
        } else {
            errorStr = "CMS ERROR";
            status = GsmOpStatus::FAILED;
        }
        return status;
    }

    const char* lastError() const override { return errorStr.c_str(); }
};

class MockBuzzer : public IBuzzer {
public:
    bool sounding = false;
    int startCount = 0;
    int stopCount = 0;

    void startAlert() override {
        sounding = true;
        ++startCount;
    }
    void stop() override {
        sounding = false;
        ++stopCount;
    }
    bool isSounding() const override { return sounding; }
    void update() override {}
};

class MockStatus : public IStatusReporter {
public:
    std::vector<DeviceStatus> statuses;
    std::vector<std::string> logs;

    void reportStatus(DeviceStatus status, const char* detail = nullptr) override {
        statuses.push_back(status);
        if (detail) {
            logs.push_back(detail);
        }
    }
    void logMessage(const char* message) override {
        if (message) logs.push_back(message);
    }
    void update() override {}
};

class MemoryKvStore : public IKvStore {
public:
    std::map<std::string, std::string> data;

    bool getString(const char* key, char* outBuf, size_t outBufSize) const override {
        auto it = data.find(key);
        if (it == data.end()) return false;
        snprintf(outBuf, outBufSize, "%s", it->second.c_str());
        return true;
    }

    bool putString(const char* key, const char* value) override {
        data[key] = value ? value : "";
        return true;
    }

    bool removeKey(const char* key) override {
        data.erase(key);
        return true;
    }
};

class MockSerialStream : public ISerialStream {
public:
    std::string rxQueue;
    std::string txLog;

    void pushRx(const char* s) { rxQueue += s; }

    int available() override { return static_cast<int>(rxQueue.size()); }
    int read() override {
        if (rxQueue.empty()) return -1;
        char c = rxQueue.front();
        rxQueue.erase(rxQueue.begin());
        return static_cast<unsigned char>(c);
    }
    size_t writeByte(uint8_t b) override {
        txLog.push_back(static_cast<char>(b));
        return 1;
    }
    size_t printStr(const char* str) override {
        txLog += str;
        return strlen(str);
    }
};

static std::vector<std::string> gCmdOutputs;
static void captureCmdOut(const char* line) {
    if (line) gCmdOutputs.push_back(line);
}

void setUp() {
    gCmdOutputs.clear();
}

void tearDown() {}

// ============================================================================
// NMEA Checksum Helper for Tests
// ============================================================================
static std::string withChecksum(const std::string& body) {
    uint8_t cs = 0;
    for (size_t i = 1; i < body.size(); ++i) {
        cs ^= static_cast<uint8_t>(body[i]);
    }
    char suffix[8];
    snprintf(suffix, sizeof(suffix), "*%02X", cs);
    return body + suffix;
}

// ============================================================================
// 1. NMEA Parsing Tests
// ============================================================================
void test_nmea_gga_valid_parse() {
    FakeClock clock;
    clock.nowMs = 5000;
    NmeaParser parser(clock);

    // 37 deg 46.4940 min N = 37.774900, 122 deg 25.1640 min W = -122.419400
    std::string gga = withChecksum("$GPGGA,123519,3746.4940,N,12225.1640,W,1,08,0.9,545.4,M,46.9,M,,");
    TEST_ASSERT_TRUE(parser.parseSentence(gga.c_str()));
    TEST_ASSERT_TRUE(parser.hasLastKnownFix());
    TEST_ASSERT_TRUE(parser.hasFreshFix(10000));

    GpsFix fix = parser.getLastKnownFix();
    TEST_ASSERT_DOUBLE_WITHIN(0.0001, 37.7749, fix.latitude);
    TEST_ASSERT_DOUBLE_WITHIN(0.0001, -122.4194, fix.longitude);
    TEST_ASSERT_EQUAL_INT(8, fix.satellites);
}

void test_nmea_rmc_southern_eastern_and_stream() {
    FakeClock clock;
    clock.nowMs = 12000;
    GpsTracker tracker(clock);

    // Sydney: -33.8688, 151.2093 => 3352.1280,S, 15112.5580,E
    std::string rmc = withChecksum("$GNRMC,081836,A,3352.1280,S,15112.5580,E,000.0,360.0,130998,011.3,E") + "\r\n";
    for (char ch : rmc) {
        tracker.feedChar(ch);
    }
    TEST_ASSERT_TRUE(tracker.hasCurrentFix());
    GpsFix fix = tracker.getLastKnownFix();
    TEST_ASSERT_DOUBLE_WITHIN(0.0001, -33.8688, fix.latitude);
    TEST_ASSERT_DOUBLE_WITHIN(0.0001, 151.2093, fix.longitude);
}

void test_nmea_invalid_checksum_and_void_preserves_last_fix() {
    FakeClock clock;
    clock.nowMs = 1000;
    NmeaParser parser(clock);

    std::string good = withChecksum("$GPGGA,123519,3746.4940,N,12225.1640,W,1,07,1.1,10.0,M,0.0,M,,");
    TEST_ASSERT_TRUE(parser.parseSentence(good.c_str()));

    clock.advance(5000);
    // Corrupt checksum
    TEST_ASSERT_FALSE(parser.parseSentence("$GPGGA,123520,0000.0000,N,00000.0000,E,1,07,1.1,10.0,M,0.0,M,,*FF"));
    TEST_ASSERT_EQUAL_UINT32(1, parser.getInvalidChecksumCount());

    // Void RMC
    std::string voidRmc = withChecksum("$GPRMC,123525,V,,,,,,,230394,,,N");
    TEST_ASSERT_FALSE(parser.parseSentence(voidRmc.c_str()));

    // Last known good fix still intact
    TEST_ASSERT_TRUE(parser.hasLastKnownFix());
    TEST_ASSERT_DOUBLE_WITHIN(0.0001, 37.7749, parser.getLastKnownFix().latitude);
}

// ============================================================================
// 2. Coordinate Formatting & SMS Message Building Tests
// ============================================================================
void test_sms_format_with_fresh_fix() {
    GpsFix fix{};
    fix.valid = true;
    fix.latitude = 37.774900;
    fix.longitude = -122.419400;
    fix.fixTimestampMs = 10000;

    char sms[SmsBuilder::MAX_SMS_LEN];
    TEST_ASSERT_TRUE(SmsBuilder::buildEmergencySms(true, true, fix, 10500, sms, sizeof(sms)));

    const char* expected =
        "EMERGENCY! A student has activated the panic button and needs immediate assistance.\n"
        "Latitude: 37.774900\n"
        "Longitude: -122.419400\n"
        "Location: https://maps.google.com/?q=37.774900,-122.419400\n"
        "Please respond immediately.";
    TEST_ASSERT_EQUAL_STRING(expected, sms);
}

void test_sms_format_no_fix_never_locked() {
    GpsFix empty{};
    char sms[SmsBuilder::MAX_SMS_LEN];
    TEST_ASSERT_TRUE(SmsBuilder::buildEmergencySms(false, false, empty, 5000, sms, sizeof(sms)));

    const char* expected =
        "EMERGENCY! A student has activated the panic button and needs immediate assistance.\n"
        "Location: unavailable (no GPS fix)\n"
        "Please respond immediately.";
    TEST_ASSERT_EQUAL_STRING(expected, sms);
}

void test_sms_format_no_fix_with_previous_fix_age() {
    GpsFix prev{};
    prev.valid = true;
    prev.latitude = 6.524379;
    prev.longitude = 3.379206;
    prev.fixTimestampMs = 10000;

    // 135 seconds later => 2m 15s
    char sms[SmsBuilder::MAX_SMS_LEN];
    TEST_ASSERT_TRUE(SmsBuilder::buildEmergencySms(false, true, prev, 145000, sms, sizeof(sms)));

    TEST_ASSERT_NOT_NULL(strstr(sms, "Location: unavailable (no GPS fix)"));
    TEST_ASSERT_NOT_NULL(strstr(sms, "Time since last fix: 2m 15s"));
    TEST_ASSERT_NOT_NULL(strstr(sms, "Please respond immediately."));
}

void test_sms_format_cancelled() {
    char sms[SmsBuilder::MAX_SMS_LEN];
    TEST_ASSERT_TRUE(SmsBuilder::buildCancelledSms(sms, sizeof(sms)));
    TEST_ASSERT_NOT_NULL(strstr(sms, "Alert cancelled"));
}

// ============================================================================
// 3. Button Debounce & Long-Press Tests
// ============================================================================
void test_button_short_press_ignored_long_press_fires_once() {
    FakeClock clock;
    PanicButton btn(clock, 50, 1500);

    // Bounce spike < 50 ms
    btn.update(true);
    clock.advance(20);
    btn.update(false);
    clock.advance(60);
    TEST_ASSERT_FALSE(btn.isPressed());
    TEST_ASSERT_FALSE(btn.consumeLongPress());

    // Short press: 500 ms
    btn.update(true);
    clock.advance(60);
    btn.update(true);
    TEST_ASSERT_TRUE(btn.isPressed());
    clock.advance(440);
    btn.update(false);
    clock.advance(60);
    btn.update(false);
    TEST_ASSERT_FALSE(btn.consumeLongPress());
    TEST_ASSERT_TRUE(btn.consumeShortPressIgnored());

    // Long press: 1500 ms
    btn.update(true);
    clock.advance(60);
    btn.update(true);  // debounced press starts at t=660
    clock.advance(1499);
    btn.update(true);
    TEST_ASSERT_FALSE(btn.consumeLongPress());

    clock.advance(1);
    btn.update(true);
    TEST_ASSERT_TRUE(btn.consumeLongPress());
    TEST_ASSERT_FALSE(btn.consumeLongPress());  // one-shot

    // Release after long press must not trigger short-press or second long-press
    btn.update(false);
    clock.advance(60);
    btn.update(false);
    TEST_ASSERT_FALSE(btn.consumeLongPress());
    TEST_ASSERT_FALSE(btn.consumeShortPressIgnored());
}

// ============================================================================
// 4. SIM800L AT Driver Tests (Mock UART Stream)
// ============================================================================
void test_gsm_at_creg_and_send_sms_flow() {
    FakeClock clock;
    MockSerialStream uart;
    Sim800Driver gsm(clock, uart);

    // Network check
    TEST_ASSERT_TRUE(gsm.startNetworkCheck());
    TEST_ASSERT_NOT_NULL(strstr(uart.txLog.c_str(), "AT\r\n"));
    uart.pushRx("OK\r\n");
    TEST_ASSERT_EQUAL_INT(static_cast<int>(GsmOpStatus::IN_PROGRESS),
                          static_cast<int>(gsm.pollNetworkCheck()));
    TEST_ASSERT_NOT_NULL(strstr(uart.txLog.c_str(), "AT+CREG?\r\n"));

    uart.pushRx("+CREG: 0,1\r\nOK\r\n");
    TEST_ASSERT_EQUAL_INT(static_cast<int>(GsmOpStatus::SUCCEEDED),
                          static_cast<int>(gsm.pollNetworkCheck()));
    TEST_ASSERT_TRUE(gsm.isNetworkRegistered());

    // SMS send
    uart.txLog.clear();
    TEST_ASSERT_TRUE(gsm.startSendSms("+15550001111", "Hello SOS"));
    TEST_ASSERT_NOT_NULL(strstr(uart.txLog.c_str(), "AT+CMGF=1\r\n"));

    uart.pushRx("OK\r\n");
    TEST_ASSERT_EQUAL_INT(static_cast<int>(GsmOpStatus::IN_PROGRESS),
                          static_cast<int>(gsm.pollSendSms()));
    TEST_ASSERT_NOT_NULL(strstr(uart.txLog.c_str(), "AT+CMGS=\"+15550001111\"\r\n"));

    // '>' prompt without newline
    uart.pushRx("> ");
    TEST_ASSERT_EQUAL_INT(static_cast<int>(GsmOpStatus::IN_PROGRESS),
                          static_cast<int>(gsm.pollSendSms()));
    TEST_ASSERT_NOT_NULL(strstr(uart.txLog.c_str(), "Hello SOS\x1A"));

    uart.pushRx("+CMGS: 12\r\nOK\r\n");
    TEST_ASSERT_EQUAL_INT(static_cast<int>(GsmOpStatus::SUCCEEDED),
                          static_cast<int>(gsm.pollSendSms()));
}

void test_gsm_creg_not_registered_fails() {
    FakeClock clock;
    MockSerialStream uart;
    Sim800Driver gsm(clock, uart);

    TEST_ASSERT_TRUE(gsm.startNetworkCheck());
    uart.pushRx("OK\r\n");
    gsm.pollNetworkCheck();
    uart.pushRx("+CREG: 0,2\r\nOK\r\n");
    TEST_ASSERT_EQUAL_INT(static_cast<int>(GsmOpStatus::FAILED),
                          static_cast<int>(gsm.pollNetworkCheck()));
    TEST_ASSERT_FALSE(gsm.isNetworkRegistered());
}

// ============================================================================
// 5. Contact Store & PIN Serial Commands Tests
// ============================================================================
void test_config_pin_protection_and_max_contacts() {
    MemoryKvStore kv;
    ContactConfigManager mgr(kv);
    mgr.load();
    SerialCommandHandler cli(mgr, captureCmdOut);

    TEST_ASSERT_FALSE(mgr.hasPin());
    cli.processLine("ADD 1234 +15550000001");
    TEST_ASSERT_EQUAL_INT(0, mgr.count());  // blocked until SETPIN

    cli.processLine("SETPIN 2468");
    TEST_ASSERT_TRUE(mgr.hasPin());

    // Wrong PIN blocked
    cli.processLine("ADD 9999 +15550000001");
    TEST_ASSERT_EQUAL_INT(0, mgr.count());

    // Add 10 contacts; 11th rejected
    for (int i = 1; i <= 10; ++i) {
        char cmd[48];
        snprintf(cmd, sizeof(cmd), "ADD 2468 +155500000%02d", i);
        cli.processLine(cmd);
    }
    TEST_ASSERT_EQUAL_INT(10, mgr.count());

    cli.processLine("ADD 2468 +15550000099");
    TEST_ASSERT_EQUAL_INT(10, mgr.count());

    // Remove by index & verify persistence reload
    cli.processLine("REMOVE 2468 1");
    TEST_ASSERT_EQUAL_INT(9, mgr.count());

    ContactConfigManager reloaded(kv);
    reloaded.load();
    TEST_ASSERT_TRUE(reloaded.hasPin());
    TEST_ASSERT_TRUE(reloaded.verifyPin("2468"));
    TEST_ASSERT_EQUAL_INT(9, reloaded.count());

    cli.processLine("CLEAR 2468");
    TEST_ASSERT_EQUAL_INT(0, mgr.count());
}

// ============================================================================
// 6. Alert State Machine Tests (Mocked GPS, GSM, Buzzer, Contacts)
// ============================================================================
void test_fsm_long_press_gps_fix_sends_all_and_times_out_buzzer() {
    FakeClock clock;
    PanicButton btn(clock, 50, 1500);
    MockGps gps;
    MockGsm gsm;
    MockBuzzer buzzer;
    MockStatus status;
    MemoryKvStore kv;
    ContactConfigManager contacts(kv);
    contacts.addContact("+15551110001");
    contacts.addContact("+15551110002");

    AlertFsm fsm(clock, btn, gps, gsm, buzzer, status, contacts);
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::IDLE), static_cast<int>(fsm.state()));

    // Short press does nothing
    btn.update(true);
    clock.advance(100);
    btn.update(true);
    clock.advance(400);
    btn.update(false);
    clock.advance(60);
    btn.update(false);
    fsm.update();
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::IDLE), static_cast<int>(fsm.state()));
    TEST_ASSERT_FALSE(buzzer.isSounding());

    // Long press triggers alert -> ACQUIRING_GPS with buzzer ON
    btn.update(true);
    clock.advance(60);
    btn.update(true);
    clock.advance(1500);
    btn.update(true);
    fsm.update();
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::ACQUIRING_GPS), static_cast<int>(fsm.state()));
    TEST_ASSERT_TRUE(buzzer.isSounding());

    // Release button
    btn.update(false);
    clock.advance(60);
    btn.update(false);

    // Acquire GPS fix after 2 seconds -> enters SENDING
    clock.advance(2000);
    gps.setFix(40.712800, -74.006000, clock.nowMs);
    fsm.update();
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::SENDING), static_cast<int>(fsm.state()));

    // Step through CREG + 2 SMS deliveries
    for (int i = 0; i < 10 && fsm.state() == AlertState::SENDING; ++i) {
        fsm.update();
    }
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::ALERTED), static_cast<int>(fsm.state()));
    TEST_ASSERT_EQUAL_INT(2, fsm.sentContactsCount());
    TEST_ASSERT_EQUAL_INT(2, static_cast<int>(gsm.sentMessages.size()));
    TEST_ASSERT_NOT_NULL(strstr(gsm.sentMessages[0].body.c_str(), "Latitude: 40.712800"));
    TEST_ASSERT_TRUE(buzzer.isSounding());

    // Buzzer keeps sounding until 60s elapse in ALERTED
    clock.advance(59000);
    fsm.update();
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::ALERTED), static_cast<int>(fsm.state()));
    TEST_ASSERT_TRUE(buzzer.isSounding());

    clock.advance(1000);
    fsm.update();
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::IDLE), static_cast<int>(fsm.state()));
    TEST_ASSERT_FALSE(buzzer.isSounding());
}

void test_fsm_gps_timeout_uses_last_known_fix_and_retries_failed_contact() {
    FakeClock clock;
    PanicButton btn(clock, 50, 1500);
    MockGps gps;
    MockGsm gsm;
    MockBuzzer buzzer;
    MockStatus status;
    MemoryKvStore kv;
    ContactConfigManager contacts(kv);
    contacts.addContact("+15552220001");
    contacts.addContact("+15552220002");

    // Previous fix from t=1000, now stale
    gps.setFix(51.507400, -0.127800, 1000);
    gps.currentFix = false;
    clock.nowMs = 61000;  // 60s old

    // CREG fails once, succeeds on retry; Contact 1 fails 3 times; Contact 2 fails once then succeeds
    gsm.cregResults = {false, true};
    gsm.smsResults = {false, false, false, false, true};

    AlertFsm fsm(clock, btn, gps, gsm, buzzer, status, contacts);

    // Long press trigger
    btn.update(true);
    clock.advance(60);
    btn.update(true);
    clock.advance(1500);
    btn.update(true);
    fsm.update();
    btn.update(false);
    clock.advance(60);
    btn.update(false);

    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::ACQUIRING_GPS), static_cast<int>(fsm.state()));

    // Wait full 30s GPS timeout without new fix
    clock.advance(AppConfig::GPS_ACQUIRE_TIMEOUT_MS);
    fsm.update();
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::SENDING), static_cast<int>(fsm.state()));

    // Run CREG retry delay and send loop
    for (int step = 0; step < 30 && fsm.state() == AlertState::SENDING; ++step) {
        clock.advance(AppConfig::GSM_CREG_RETRY_DELAY_MS);
        fsm.update();
    }

    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::ALERTED), static_cast<int>(fsm.state()));
    TEST_ASSERT_EQUAL_INT(2, gsm.cregCalls);
    TEST_ASSERT_EQUAL_INT(5, gsm.smsCalls);
    TEST_ASSERT_EQUAL_INT(1, fsm.sentContactsCount());
    TEST_ASSERT_EQUAL_INT(1, fsm.failedContactsCount());
    TEST_ASSERT_EQUAL_INT(1, static_cast<int>(gsm.sentMessages.size()));
    TEST_ASSERT_EQUAL_STRING("+15552220002", gsm.sentMessages[0].phone.c_str());
    TEST_ASSERT_NOT_NULL(strstr(gsm.sentMessages[0].body.c_str(), "Location: unavailable (no GPS fix)"));
    TEST_ASSERT_NOT_NULL(strstr(gsm.sentMessages[0].body.c_str(), "Time since last fix:"));
}

void test_fsm_cancel_in_alerted_stops_buzzer_and_sends_followup() {
    FakeClock clock;
    PanicButton btn(clock, 50, 1500);
    MockGps gps;
    MockGsm gsm;
    MockBuzzer buzzer;
    MockStatus status;
    MemoryKvStore kv;
    ContactConfigManager contacts(kv);
    contacts.addContact("+15553330001");
    contacts.addContact("+15553330002");

    gps.setFix(35.676200, 139.650300, 100);
    AlertFsm fsm(clock, btn, gps, gsm, buzzer, status, contacts);

    // Trigger alert
    btn.update(true);
    clock.advance(60);
    btn.update(true);
    clock.advance(1500);
    btn.update(true);
    fsm.update();
    btn.update(false);
    clock.advance(60);
    btn.update(false);

    for (int i = 0; i < 15 && fsm.state() != AlertState::ALERTED; ++i) {
        fsm.update();
    }
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::ALERTED), static_cast<int>(fsm.state()));
    TEST_ASSERT_TRUE(buzzer.isSounding());
    gsm.sentMessages.clear();

    // Long press to cancel during ALERTED
    clock.advance(5000);
    btn.update(true);
    clock.advance(60);
    btn.update(true);
    clock.advance(1500);
    btn.update(true);
    fsm.update();

    TEST_ASSERT_FALSE(buzzer.isSounding());
    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::CANCELLED), static_cast<int>(fsm.state()));

    for (int i = 0; i < 15 && fsm.state() == AlertState::CANCELLED; ++i) {
        fsm.update();
    }

    TEST_ASSERT_EQUAL_INT(static_cast<int>(AlertState::IDLE), static_cast<int>(fsm.state()));
    TEST_ASSERT_EQUAL_INT(2, fsm.cancelSentCount());
    TEST_ASSERT_EQUAL_INT(2, static_cast<int>(gsm.sentMessages.size()));
    TEST_ASSERT_NOT_NULL(strstr(gsm.sentMessages[0].body.c_str(), "Alert cancelled"));
    TEST_ASSERT_NOT_NULL(strstr(gsm.sentMessages[1].body.c_str(), "Alert cancelled"));
}

int main(int, char**) {
    UNITY_BEGIN();
    RUN_TEST(test_nmea_gga_valid_parse);
    RUN_TEST(test_nmea_rmc_southern_eastern_and_stream);
    RUN_TEST(test_nmea_invalid_checksum_and_void_preserves_last_fix);
    RUN_TEST(test_sms_format_with_fresh_fix);
    RUN_TEST(test_sms_format_no_fix_never_locked);
    RUN_TEST(test_sms_format_no_fix_with_previous_fix_age);
    RUN_TEST(test_sms_format_cancelled);
    RUN_TEST(test_button_short_press_ignored_long_press_fires_once);
    RUN_TEST(test_gsm_at_creg_and_send_sms_flow);
    RUN_TEST(test_gsm_creg_not_registered_fails);
    RUN_TEST(test_config_pin_protection_and_max_contacts);
    RUN_TEST(test_fsm_long_press_gps_fix_sends_all_and_times_out_buzzer);
    RUN_TEST(test_fsm_gps_timeout_uses_last_known_fix_and_retries_failed_contact);
    RUN_TEST(test_fsm_cancel_in_alerted_stops_buzzer_and_sends_followup);
    return UNITY_END();
}
