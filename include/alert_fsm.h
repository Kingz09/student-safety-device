#ifndef ALERT_FSM_H
#define ALERT_FSM_H

#include <stdint.h>
#include <stddef.h>
#include "app_config.h"
#include "button.h"
#include "hal_interfaces.h"
#include "sms_builder.h"

enum class AlertState {
    IDLE,
    ACTIVATING,
    ACQUIRING_GPS,
    SENDING,
    ALERTED,
    CANCELLED
};

const char* alertStateToString(AlertState state);

/**
 * Non-blocking panic alert finite state machine.
 * Coordinates button long-press, GPS acquisition, GSM delivery with retries,
 * 60-second alert buzzer, and follow-up cancellation messages.
 */
class AlertFsm {
public:
    AlertFsm(const IClock& clock,
             PanicButton& button,
             IGpsDriver& gps,
             IGsmDriver& gsm,
             IBuzzer& buzzer,
             IStatusReporter& status,
             IContactStore& contacts);

    void update();

    AlertState state() const { return state_; }
    size_t sentContactsCount() const { return sentContactsCount_; }
    size_t failedContactsCount() const { return failedContactsCount_; }
    size_t cancelSentCount() const { return cancelSentCount_; }

private:
    enum class SendSubstate {
        START_CREG,
        WAIT_CREG,
        WAIT_CREG_RETRY,
        PREPARE_CONTACT,
        WAIT_SMS_RESULT
    };

    void enterState(AlertState next);
    void handleIdle();
    void handleActivating();
    void handleAcquiringGps();
    void handleSending(bool isCancellation);
    void handleAlerted();
    void handleCancelled();

    void startSendLoop(bool isCancellation);

    const IClock& clock_;
    PanicButton& button_;
    IGpsDriver& gps_;
    IGsmDriver& gsm_;
    IBuzzer& buzzer_;
    IStatusReporter& status_;
    IContactStore& contacts_;

    AlertState state_ = AlertState::IDLE;
    SendSubstate sendSubstate_ = SendSubstate::START_CREG;

    uint32_t stateEnteredMs_ = 0;
    uint32_t baselineGpsFixCount_ = 0;
    bool freshFixAcquired_ = false;

    uint8_t cregRetries_ = 0;
    uint32_t cregRetryWaitStartMs_ = 0;

    size_t contactIndex_ = 0;
    uint8_t contactAttempt_ = 0;
    size_t sentContactsCount_ = 0;
    size_t failedContactsCount_ = 0;
    size_t cancelSentCount_ = 0;

    char currentSms_[SmsBuilder::MAX_SMS_LEN];
    char currentPhone_[AppConfig::MAX_PHONE_LEN + 1];
};

#endif  // ALERT_FSM_H
