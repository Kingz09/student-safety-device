#ifndef BATTERY_H
#define BATTERY_H

#include <stdint.h>
#include "app_config.h"
#include "hal_interfaces.h"

/**
 * Optional single-cell Li-ion battery monitor via ADC voltage divider.
 */
class BatteryMonitor {
public:
    using AdcReadFn = int (*)();

    BatteryMonitor(const IClock& clock, AdcReadFn adcReadFn);

    void update(IStatusReporter& status);
    float lastVoltage() const { return lastVoltage_; }
    bool isLowBattery() const { return lowBattery_; }

    static float countsToVoltage(int rawCounts);

private:
    const IClock& clock_;
    AdcReadFn adcReadFn_;
    uint32_t lastPollMs_ = 0;
    bool initialized_ = false;
    bool lowBattery_ = false;
    float lastVoltage_ = 0.0f;
};

#endif  // BATTERY_H
