#ifndef BUZZER_H
#define BUZZER_H

#include <stdint.h>
#include "app_config.h"
#include "hal_interfaces.h"

/**
 * Non-blocking active buzzer controller.
 * Pulses the buzzer driver GPIO to maximize audibility and save battery peak current.
 */
class ActiveBuzzer : public IBuzzer {
public:
    using PinWriteFn = void (*)(bool high);

    ActiveBuzzer(const IClock& clock,
                 PinWriteFn writeFn,
                 uint32_t onMs = AppConfig::BUZZER_PULSE_ON_MS,
                 uint32_t offMs = AppConfig::BUZZER_PULSE_OFF_MS);

    void startAlert() override;
    void stop() override;
    bool isSounding() const override { return active_; }
    bool isOutputHigh() const { return outputHigh_; }
    void update() override;

private:
    const IClock& clock_;
    PinWriteFn writeFn_;
    uint32_t onMs_;
    uint32_t offMs_;

    bool active_ = false;
    bool outputHigh_ = false;
    uint32_t lastToggleMs_ = 0;
};

#endif  // BUZZER_H
