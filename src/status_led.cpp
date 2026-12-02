#include "status_led.h"

#include <stdio.h>

StatusLedReporter::StatusLedReporter(const IClock& clock,
                                     LedWriteFn ledWriteFn,
                                     LogWriteFn logWriteFn)
    : clock_(clock), ledWriteFn_(ledWriteFn), logWriteFn_(logWriteFn) {}

const char* StatusLedReporter::statusName(DeviceStatus status) {
    switch (status) {
        case DeviceStatus::READY:              return "READY";
        case DeviceStatus::ACTIVATING:         return "ACTIVATING";
        case DeviceStatus::GPS_ACQUIRING:      return "GPS_ACQUIRING";
        case DeviceStatus::GPS_FIX_ACQUIRED:   return "GPS_FIX_ACQUIRED";
        case DeviceStatus::NETWORK_REGISTERED: return "NETWORK_REGISTERED";
        case DeviceStatus::SENDING_ALERT:      return "SENDING_ALERT";
        case DeviceStatus::ALERT_SENT:         return "ALERT_SENT";
        case DeviceStatus::CANCELLED:          return "CANCELLED";
        case DeviceStatus::ERROR_NO_SIGNAL:    return "ERROR_NO_SIGNAL";
        case DeviceStatus::ERROR_SEND_FAILED:  return "ERROR_SEND_FAILED";
        case DeviceStatus::LOW_BATTERY:        return "LOW_BATTERY";
    }
    return "UNKNOWN";
}

void StatusLedReporter::setLed(bool on) {
    if (ledOn_ != on) {
        ledOn_ = on;
        if (ledWriteFn_) {
            ledWriteFn_(on);
        }
    }
}

void StatusLedReporter::reportStatus(DeviceStatus status, const char* detail) {
    currentStatus_ = status;
    lastToggleMs_ = clock_.millis();
    stepPhase_ = 0;

    if (logWriteFn_) {
        char buf[160];
        if (detail && detail[0] != '\0') {
            snprintf(buf, sizeof(buf), "[STATUS:%s] %s", statusName(status), detail);
        } else {
            snprintf(buf, sizeof(buf), "[STATUS:%s]", statusName(status));
        }
        logWriteFn_(buf);
    }

    if (status == DeviceStatus::ALERT_SENT) {
        setLed(true);
    } else {
        setLed(true);
    }
}

void StatusLedReporter::logMessage(const char* message) {
    if (logWriteFn_ && message) {
        logWriteFn_(message);
    }
}

void StatusLedReporter::update() {
    const uint32_t now = clock_.millis();
    const uint32_t elapsed = now - lastToggleMs_;

    switch (currentStatus_) {
        case DeviceStatus::READY:
            // Heartbeat: 100 ms ON, 2900 ms OFF
            if (ledOn_ && elapsed >= 100) {
                setLed(false);
                lastToggleMs_ = now;
            } else if (!ledOn_ && elapsed >= 2900) {
                setLed(true);
                lastToggleMs_ = now;
            }
            break;

        case DeviceStatus::ACTIVATING:
        case DeviceStatus::GPS_ACQUIRING:
            // Medium-fast blink: 150 ms ON / 150 ms OFF
            if (elapsed >= 150) {
                setLed(!ledOn_);
                lastToggleMs_ = now;
            }
            break;

        case DeviceStatus::GPS_FIX_ACQUIRED:
        case DeviceStatus::NETWORK_REGISTERED:
        case DeviceStatus::SENDING_ALERT:
            // Rapid blink: 80 ms ON / 80 ms OFF
            if (elapsed >= 80) {
                setLed(!ledOn_);
                lastToggleMs_ = now;
            }
            break;

        case DeviceStatus::ALERT_SENT:
            setLed(true);
            break;

        case DeviceStatus::CANCELLED:
            setLed(false);
            break;

        case DeviceStatus::ERROR_NO_SIGNAL:
        case DeviceStatus::ERROR_SEND_FAILED:
        case DeviceStatus::LOW_BATTERY:
            // Triple blink error pattern: 3x (100ms ON, 100ms OFF), then 700ms pause
            if (stepPhase_ < 5) {
                if (elapsed >= 100) {
                    setLed(!ledOn_);
                    lastToggleMs_ = now;
                    ++stepPhase_;
                }
            } else {
                setLed(false);
                if (elapsed >= 700) {
                    setLed(true);
                    lastToggleMs_ = now;
                    stepPhase_ = 0;
                }
            }
            break;
    }
}
