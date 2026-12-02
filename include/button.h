#ifndef BUTTON_H
#define BUTTON_H

#include <stdint.h>
#include "app_config.h"
#include "hal_interfaces.h"

/**
 * Non-blocking debounced button handler distinguishing short presses (ignored)
 * from long presses (triggering an event once the hold threshold is reached).
 */
class PanicButton {
public:
    PanicButton(const IClock& clock,
                uint32_t debounceMs = AppConfig::BUTTON_DEBOUNCE_MS,
                uint32_t longPressMs = AppConfig::BUTTON_LONG_PRESS_MS);

    /**
     * Feed the current physical button state (true = pressed / active low).
     */
    void update(bool rawPressed);

    /**
     * Returns true once when a long press threshold has been crossed.
     */
    bool consumeLongPress();

    /**
     * Returns true once if a short press was released before the long-press threshold.
     */
    bool consumeShortPressIgnored();

    bool isPressed() const { return debouncedPressed_; }

private:
    const IClock& clock_;
    uint32_t debounceMs_;
    uint32_t longPressMs_;

    bool lastRawPressed_ = false;
    bool debouncedPressed_ = false;
    uint32_t lastDebounceChangeMs_ = 0;

    uint32_t pressStartMs_ = 0;
    bool longPressFired_ = false;
    bool longPressPending_ = false;
    bool shortPressPending_ = false;
};

#endif  // BUTTON_H
