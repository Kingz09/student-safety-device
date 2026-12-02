#include "button.h"

PanicButton::PanicButton(const IClock& clock, uint32_t debounceMs, uint32_t longPressMs)
    : clock_(clock), debounceMs_(debounceMs), longPressMs_(longPressMs) {}

void PanicButton::update(bool rawPressed) {
    const uint32_t now = clock_.millis();

    if (rawPressed != lastRawPressed_) {
        lastRawPressed_ = rawPressed;
        lastDebounceChangeMs_ = now;
    }

    if ((now - lastDebounceChangeMs_) >= debounceMs_) {
        if (rawPressed != debouncedPressed_) {
            debouncedPressed_ = rawPressed;
            if (debouncedPressed_) {
                pressStartMs_ = now;
                longPressFired_ = false;
            } else {
                if (!longPressFired_) {
                    shortPressPending_ = true;
                }
            }
        }
    }

    if (debouncedPressed_ && !longPressFired_) {
        if ((now - pressStartMs_) >= longPressMs_) {
            longPressFired_ = true;
            longPressPending_ = true;
        }
    }
}

bool PanicButton::consumeLongPress() {
    if (!longPressPending_) {
        return false;
    }
    longPressPending_ = false;
    return true;
}

bool PanicButton::consumeShortPressIgnored() {
    if (!shortPressPending_) {
        return false;
    }
    shortPressPending_ = false;
    return true;
}
