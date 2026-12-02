#include "buzzer.h"

ActiveBuzzer::ActiveBuzzer(const IClock& clock,
                           PinWriteFn writeFn,
                           uint32_t onMs,
                           uint32_t offMs)
    : clock_(clock), writeFn_(writeFn), onMs_(onMs), offMs_(offMs) {}

void ActiveBuzzer::startAlert() {
    active_ = true;
    outputHigh_ = true;
    lastToggleMs_ = clock_.millis();
    if (writeFn_) {
        writeFn_(true);
    }
}

void ActiveBuzzer::stop() {
    active_ = false;
    outputHigh_ = false;
    if (writeFn_) {
        writeFn_(false);
    }
}

void ActiveBuzzer::update() {
    if (!active_) {
        return;
    }

    const uint32_t now = clock_.millis();
    const uint32_t interval = outputHigh_ ? onMs_ : offMs_;
    if (interval == 0) {
        return;
    }

    if ((now - lastToggleMs_) >= interval) {
        outputHigh_ = !outputHigh_;
        lastToggleMs_ = now;
        if (writeFn_) {
            writeFn_(outputHigh_);
        }
    }
}
