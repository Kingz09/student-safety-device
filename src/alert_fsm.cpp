#include "alert_fsm.h"

#include <stdio.h>
#include <string.h>

const char* alertStateToString(AlertState state) {
    switch (state) {
        case AlertState::IDLE:          return "IDLE";
        case AlertState::ACTIVATING:    return "ACTIVATING";
        case AlertState::ACQUIRING_GPS: return "ACQUIRING_GPS";
        case AlertState::SENDING:       return "SENDING";
        case AlertState::ALERTED:       return "ALERTED";
        case AlertState::CANCELLED:     return "CANCELLED";
    }
    return "UNKNOWN";
}

AlertFsm::AlertFsm(const IClock& clock,
                   PanicButton& button,
                   IGpsDriver& gps,
                   IGsmDriver& gsm,
                   IBuzzer& buzzer,
                   IStatusReporter& status,
                   IContactStore& contacts)
    : clock_(clock),
      button_(button),
      gps_(gps),
      gsm_(gsm),
      buzzer_(buzzer),
      status_(status),
      contacts_(contacts) {
    memset(currentSms_, 0, sizeof(currentSms_));
    memset(currentPhone_, 0, sizeof(currentPhone_));
}

void AlertFsm::enterState(AlertState next) {
    state_ = next;
    stateEnteredMs_ = clock_.millis();
}

void AlertFsm::update() {
    switch (state_) {
        case AlertState::IDLE:
            handleIdle();
            break;
        case AlertState::ACTIVATING:
            handleActivating();
            break;
        case AlertState::ACQUIRING_GPS:
            handleAcquiringGps();
            break;
        case AlertState::SENDING:
            handleSending(false);
            break;
        case AlertState::ALERTED:
            handleAlerted();
            break;
        case AlertState::CANCELLED:
            handleCancelled();
            break;
    }
}

void AlertFsm::handleIdle() {
    if (button_.consumeLongPress()) {
        sentContactsCount_ = 0;
        failedContactsCount_ = 0;
        cancelSentCount_ = 0;
        freshFixAcquired_ = false;
        enterState(AlertState::ACTIVATING);
        handleActivating();
    }
}

void AlertFsm::handleActivating() {
    buzzer_.startAlert();
    status_.reportStatus(DeviceStatus::ACTIVATING, "Panic long-press detected");
    baselineGpsFixCount_ = gps_.getFixCount();
    enterState(AlertState::ACQUIRING_GPS);
    status_.reportStatus(DeviceStatus::GPS_ACQUIRING, "Waiting up to 30s for GPS fix");
}

void AlertFsm::handleAcquiringGps() {
    // Allow cancelling before any SMS has been transmitted
    if (button_.consumeLongPress()) {
        buzzer_.stop();
        status_.reportStatus(DeviceStatus::CANCELLED, "Cancelled before sending SMS");
        enterState(AlertState::IDLE);
        status_.reportStatus(DeviceStatus::READY);
        return;
    }

    const bool gotNewFix = (gps_.getFixCount() > baselineGpsFixCount_);
    const bool hasFresh = gps_.hasCurrentFix();

    if (gotNewFix || hasFresh) {
        freshFixAcquired_ = true;
        status_.reportStatus(DeviceStatus::GPS_FIX_ACQUIRED, "GPS position locked");
        SmsBuilder::buildEmergencySms(true,
                                      gps_.hasLastKnownFix(),
                                      gps_.getLastKnownFix(),
                                      clock_.millis(),
                                      currentSms_,
                                      sizeof(currentSms_));
        startSendLoop(false);
        return;
    }

    if ((clock_.millis() - stateEnteredMs_) >= AppConfig::GPS_ACQUIRE_TIMEOUT_MS) {
        freshFixAcquired_ = false;
        status_.logMessage("[GPS] 30s timeout reached without fresh fix");
        SmsBuilder::buildEmergencySms(false,
                                      gps_.hasLastKnownFix(),
                                      gps_.getLastKnownFix(),
                                      clock_.millis(),
                                      currentSms_,
                                      sizeof(currentSms_));
        startSendLoop(false);
    }
}

void AlertFsm::startSendLoop(bool isCancellation) {
    cregRetries_ = 0;
    contactIndex_ = 0;
    contactAttempt_ = 0;
    sendSubstate_ = SendSubstate::START_CREG;
    enterState(isCancellation ? AlertState::CANCELLED : AlertState::SENDING);
    if (!isCancellation) {
        status_.reportStatus(DeviceStatus::SENDING_ALERT, "Checking network registration");
    }
}

void AlertFsm::handleSending(bool isCancellation) {
    if (!isCancellation && button_.consumeLongPress()) {
        buzzer_.stop();
        status_.reportStatus(DeviceStatus::CANCELLED, "Alert cancelled during send");
        if (sentContactsCount_ > 0) {
            SmsBuilder::buildCancelledSms(currentSms_, sizeof(currentSms_));
            startSendLoop(true);
        } else {
            enterState(AlertState::IDLE);
            status_.reportStatus(DeviceStatus::READY);
        }
        return;
    }

    if (contacts_.count() == 0) {
        if (!isCancellation) {
            status_.reportStatus(DeviceStatus::ERROR_SEND_FAILED, "No emergency contacts stored");
            enterState(AlertState::ALERTED);
        } else {
            enterState(AlertState::IDLE);
            status_.reportStatus(DeviceStatus::READY);
        }
        return;
    }

    char logBuf[128];

    switch (sendSubstate_) {
        case SendSubstate::START_CREG:
            if (gsm_.startNetworkCheck()) {
                sendSubstate_ = SendSubstate::WAIT_CREG;
            } else {
                status_.reportStatus(DeviceStatus::ERROR_NO_SIGNAL, "GSM busy/unavailable");
                ++cregRetries_;
                if (cregRetries_ < AppConfig::GSM_CREG_MAX_RETRIES) {
                    cregRetryWaitStartMs_ = clock_.millis();
                    sendSubstate_ = SendSubstate::WAIT_CREG_RETRY;
                } else {
                    if (!isCancellation) {
                        status_.reportStatus(DeviceStatus::ERROR_SEND_FAILED, "Network check failed");
                        enterState(AlertState::ALERTED);
                    } else {
                        enterState(AlertState::IDLE);
                        status_.reportStatus(DeviceStatus::READY);
                    }
                }
            }
            break;

        case SendSubstate::WAIT_CREG: {
            GsmOpStatus st = gsm_.pollNetworkCheck();
            if (st == GsmOpStatus::IN_PROGRESS || st == GsmOpStatus::IDLE) {
                return;
            }
            if (st == GsmOpStatus::SUCCEEDED && gsm_.isNetworkRegistered()) {
                status_.reportStatus(DeviceStatus::NETWORK_REGISTERED, "SIM registered on network");
                sendSubstate_ = SendSubstate::PREPARE_CONTACT;
            } else {
                ++cregRetries_;
                snprintf(logBuf, sizeof(logBuf),
                         "[GSM] No network registration (attempt %u/%u): %s",
                         static_cast<unsigned>(cregRetries_),
                         static_cast<unsigned>(AppConfig::GSM_CREG_MAX_RETRIES),
                         gsm_.lastError());
                status_.reportStatus(DeviceStatus::ERROR_NO_SIGNAL, logBuf);

                if (cregRetries_ < AppConfig::GSM_CREG_MAX_RETRIES) {
                    cregRetryWaitStartMs_ = clock_.millis();
                    sendSubstate_ = SendSubstate::WAIT_CREG_RETRY;
                } else {
                    if (!isCancellation) {
                        status_.reportStatus(DeviceStatus::ERROR_SEND_FAILED, "No cellular signal");
                        enterState(AlertState::ALERTED);
                    } else {
                        enterState(AlertState::IDLE);
                        status_.reportStatus(DeviceStatus::READY);
                    }
                }
            }
            break;
        }

        case SendSubstate::WAIT_CREG_RETRY:
            if ((clock_.millis() - cregRetryWaitStartMs_) >= AppConfig::GSM_CREG_RETRY_DELAY_MS) {
                sendSubstate_ = SendSubstate::START_CREG;
            }
            break;

        case SendSubstate::PREPARE_CONTACT:
            if (contactIndex_ >= contacts_.count()) {
                if (!isCancellation) {
                    if (sentContactsCount_ > 0) {
                        snprintf(logBuf, sizeof(logBuf), "Sent=%u Failed=%u",
                                 static_cast<unsigned>(sentContactsCount_),
                                 static_cast<unsigned>(failedContactsCount_));
                        status_.reportStatus(DeviceStatus::ALERT_SENT, logBuf);
                    } else {
                        status_.reportStatus(DeviceStatus::ERROR_SEND_FAILED, "All SMS deliveries failed");
                    }
                    enterState(AlertState::ALERTED);
                } else {
                    snprintf(logBuf, sizeof(logBuf), "Cancellation notices sent=%u",
                             static_cast<unsigned>(cancelSentCount_));
                    status_.logMessage(logBuf);
                    enterState(AlertState::IDLE);
                    status_.reportStatus(DeviceStatus::READY);
                }
                return;
            }

            if (!contacts_.get(contactIndex_, currentPhone_, sizeof(currentPhone_))) {
                ++contactIndex_;
                contactAttempt_ = 0;
                return;
            }

            if (gsm_.startSendSms(currentPhone_, currentSms_)) {
                sendSubstate_ = SendSubstate::WAIT_SMS_RESULT;
            } else {
                ++contactAttempt_;
                snprintf(logBuf, sizeof(logBuf),
                         "[SMS] Failed to initiate send to %s (attempt %u/%u)",
                         currentPhone_,
                         static_cast<unsigned>(contactAttempt_),
                         static_cast<unsigned>(AppConfig::GSM_SMS_MAX_ATTEMPTS));
                status_.logMessage(logBuf);
                if (contactAttempt_ >= AppConfig::GSM_SMS_MAX_ATTEMPTS) {
                    if (!isCancellation) {
                        ++failedContactsCount_;
                    }
                    ++contactIndex_;
                    contactAttempt_ = 0;
                }
            }
            break;

        case SendSubstate::WAIT_SMS_RESULT: {
            GsmOpStatus st = gsm_.pollSendSms();
            if (st == GsmOpStatus::IN_PROGRESS || st == GsmOpStatus::IDLE) {
                return;
            }

            if (st == GsmOpStatus::SUCCEEDED) {
                snprintf(logBuf, sizeof(logBuf),
                         "[SMS] %s delivered to %s (attempt %u)",
                         isCancellation ? "Cancellation" : "Emergency alert",
                         currentPhone_,
                         static_cast<unsigned>(contactAttempt_ + 1));
                status_.logMessage(logBuf);
                if (isCancellation) {
                    ++cancelSentCount_;
                } else {
                    ++sentContactsCount_;
                }
                ++contactIndex_;
                contactAttempt_ = 0;
                sendSubstate_ = SendSubstate::PREPARE_CONTACT;
            } else {
                ++contactAttempt_;
                snprintf(logBuf, sizeof(logBuf),
                         "[SMS] Delivery failed to %s (attempt %u/%u): %s",
                         currentPhone_,
                         static_cast<unsigned>(contactAttempt_),
                         static_cast<unsigned>(AppConfig::GSM_SMS_MAX_ATTEMPTS),
                         gsm_.lastError());
                status_.logMessage(logBuf);

                if (contactAttempt_ < AppConfig::GSM_SMS_MAX_ATTEMPTS) {
                    sendSubstate_ = SendSubstate::PREPARE_CONTACT;
                } else {
                    if (!isCancellation) {
                        ++failedContactsCount_;
                    }
                    ++contactIndex_;
                    contactAttempt_ = 0;
                    sendSubstate_ = SendSubstate::PREPARE_CONTACT;
                }
            }
            break;
        }
    }
}

void AlertFsm::handleAlerted() {
    if (button_.consumeLongPress()) {
        buzzer_.stop();
        status_.reportStatus(DeviceStatus::CANCELLED, "Alert cancelled by user");
        SmsBuilder::buildCancelledSms(currentSms_, sizeof(currentSms_));
        startSendLoop(true);
        return;
    }

    if ((clock_.millis() - stateEnteredMs_) >= AppConfig::ALERT_BUZZER_TIMEOUT_MS) {
        buzzer_.stop();
        status_.logMessage("[ALERT] 60s buzzer timeout elapsed");
        enterState(AlertState::IDLE);
        status_.reportStatus(DeviceStatus::READY);
    }
}

void AlertFsm::handleCancelled() {
    handleSending(true);
}
