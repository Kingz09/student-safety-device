#include "battery.h"

#include <stdio.h>

BatteryMonitor::BatteryMonitor(const IClock& clock, AdcReadFn adcReadFn)
    : clock_(clock), adcReadFn_(adcReadFn) {}

float BatteryMonitor::countsToVoltage(int rawCounts) {
    if (rawCounts < 0) rawCounts = 0;
    if (rawCounts > AppConfig::BATTERY_ADC_MAX_COUNTS) {
        rawCounts = AppConfig::BATTERY_ADC_MAX_COUNTS;
    }
    return (static_cast<float>(rawCounts) / static_cast<float>(AppConfig::BATTERY_ADC_MAX_COUNTS)) *
           AppConfig::BATTERY_ADC_REF_VOLTS *
           AppConfig::BATTERY_DIVIDER_RATIO;
}

void BatteryMonitor::update(IStatusReporter& status) {
    if (!AppConfig::ENABLE_BATTERY_MONITOR || !adcReadFn_) {
        return;
    }

    const uint32_t now = clock_.millis();
    if (initialized_ && (now - lastPollMs_) < AppConfig::BATTERY_POLL_MS) {
        return;
    }
    initialized_ = true;
    lastPollMs_ = now;

    lastVoltage_ = countsToVoltage(adcReadFn_());
    // 0.10V hysteresis above BATTERY_LOW_VOLTS before clearing low-battery warning
    if (!lowBattery_ && lastVoltage_ > 0.5f && lastVoltage_ <= AppConfig::BATTERY_LOW_VOLTS) {
        lowBattery_ = true;
        char msg[64];
        snprintf(msg, sizeof(msg), "Battery low: %.2fV", static_cast<double>(lastVoltage_));
        status.reportStatus(DeviceStatus::LOW_BATTERY, msg);
    } else if (lowBattery_ && lastVoltage_ >= (AppConfig::BATTERY_LOW_VOLTS + 0.10f)) {
        lowBattery_ = false;
    }
}
