#ifndef HAL_INTERFACES_H
#define HAL_INTERFACES_H

#include <stdint.h>
#include <stddef.h>
#include "app_config.h"

/**
 * Abstract millisecond clock so timing logic can be unit-tested deterministically.
 */
class IClock {
public:
    virtual ~IClock() = default;
    virtual uint32_t millis() const = 0;
};

/**
 * Snapshot of a parsed GPS fix.
 */
struct GpsFix {
    bool valid = false;
    double latitude = 0.0;
    double longitude = 0.0;
    uint32_t fixTimestampMs = 0;
    uint8_t satellites = 0;
    float hdop = 99.9f;
};

/**
 * Abstract GPS provider used by the alert state machine.
 */
class IGpsDriver {
public:
    virtual ~IGpsDriver() = default;
    virtual void update() = 0;
    virtual bool hasCurrentFix() const = 0;
    virtual bool hasLastKnownFix() const = 0;
    virtual GpsFix getLastKnownFix() const = 0;
    virtual uint32_t getFixCount() const = 0;
};

/**
 * Asynchronous step result for GSM operations.
 */
enum class GsmOpStatus {
    IDLE,
    IN_PROGRESS,
    SUCCEEDED,
    FAILED
};

/**
 * Abstract non-blocking GSM driver (AT+CREG?, AT+CMGF=1, AT+CMGS).
 */
class IGsmDriver {
public:
    virtual ~IGsmDriver() = default;
    virtual void update() = 0;

    virtual bool startNetworkCheck() = 0;
    virtual GsmOpStatus pollNetworkCheck() = 0;
    virtual bool isNetworkRegistered() const = 0;

    virtual bool startSendSms(const char* phoneNumber, const char* message) = 0;
    virtual GsmOpStatus pollSendSms() = 0;
    virtual const char* lastError() const = 0;
};

/**
 * Abstract buzzer interface.
 */
class IBuzzer {
public:
    virtual ~IBuzzer() = default;
    virtual void startAlert() = 0;
    virtual void stop() = 0;
    virtual bool isSounding() const = 0;
    virtual void update() = 0;
};

/**
 * Device status categories surfaced on LED and serial output.
 */
enum class DeviceStatus {
    READY,
    ACTIVATING,
    GPS_ACQUIRING,
    GPS_FIX_ACQUIRED,
    NETWORK_REGISTERED,
    SENDING_ALERT,
    ALERT_SENT,
    CANCELLED,
    ERROR_NO_SIGNAL,
    ERROR_SEND_FAILED,
    LOW_BATTERY
};

/**
 * Abstract status indicator & event logger.
 */
class IStatusReporter {
public:
    virtual ~IStatusReporter() = default;
    virtual void reportStatus(DeviceStatus status, const char* detail = nullptr) = 0;
    virtual void logMessage(const char* message) = 0;
    virtual void update() = 0;
};

/**
 * Abstract persistent contact store (up to MAX_EMERGENCY_CONTACTS numbers).
 */
class IContactStore {
public:
    virtual ~IContactStore() = default;
    virtual size_t count() const = 0;
    virtual bool get(size_t index, char* outBuf, size_t outBufSize) const = 0;
};

#endif  // HAL_INTERFACES_H
