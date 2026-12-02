#ifndef STATUS_LED_H
#define STATUS_LED_H

#include <stdint.h>
#include "hal_interfaces.h"

/**
 * Non-blocking status LED controller + serial status reporter.
 */
class StatusLedReporter : public IStatusReporter {
public:
    using LedWriteFn = void (*)(bool on);
    using LogWriteFn = void (*)(const char* line);

    StatusLedReporter(const IClock& clock, LedWriteFn ledWriteFn, LogWriteFn logWriteFn);

    void reportStatus(DeviceStatus status, const char* detail = nullptr) override;
    void logMessage(const char* message) override;
    void update() override;

    DeviceStatus currentStatus() const { return currentStatus_; }
    bool isLedOn() const { return ledOn_; }

private:
    void setLed(bool on);
    static const char* statusName(DeviceStatus status);

    const IClock& clock_;
    LedWriteFn ledWriteFn_;
    LogWriteFn logWriteFn_;

    DeviceStatus currentStatus_ = DeviceStatus::READY;
    bool ledOn_ = false;
    uint32_t lastToggleMs_ = 0;
    uint8_t stepPhase_ = 0;
};

#endif  // STATUS_LED_H
