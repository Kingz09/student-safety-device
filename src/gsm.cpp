#include "gsm.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

Sim800Driver::Sim800Driver(const IClock& clock, ISerialStream& serial)
    : clock_(clock), serial_(serial) {
    memset(rxBuf_, 0, sizeof(rxBuf_));
    memset(lastError_, 0, sizeof(lastError_));
}

void Sim800Driver::flushInput() {
    while (serial_.available() > 0) {
        (void)serial_.read();
    }
    rxLen_ = 0;
    rxBuf_[0] = '\0';
}

bool Sim800Driver::startNetworkCheck() {
    if (opStatus_ == GsmOpStatus::IN_PROGRESS) {
        return false;
    }
    flushInput();
    opKind_ = OpKind::CHECK_NETWORK;
    opStatus_ = GsmOpStatus::IN_PROGRESS;
    sawCregRegistered_ = false;
    networkRegistered_ = false;
    lastError_[0] = '\0';

    serial_.printStr("AT\r\n");
    step_ = Step::NET_WAIT_AT_OK;
    stepStartMs_ = clock_.millis();
    return true;
}

GsmOpStatus Sim800Driver::pollNetworkCheck() {
    if (opKind_ != OpKind::CHECK_NETWORK) {
        return GsmOpStatus::IDLE;
    }
    update();
    return opStatus_;
}

bool Sim800Driver::startSendSms(const char* phoneNumber, const char* message) {
    if (opStatus_ == GsmOpStatus::IN_PROGRESS || !phoneNumber || !message) {
        return false;
    }
    flushInput();
    opKind_ = OpKind::SEND_SMS;
    opStatus_ = GsmOpStatus::IN_PROGRESS;
    pendingPhone_ = phoneNumber;
    pendingMessage_ = message;
    sawCmgsConfirm_ = false;
    lastError_[0] = '\0';

    serial_.printStr("AT+CMGF=1\r\n");
    step_ = Step::SMS_WAIT_CMGF_OK;
    stepStartMs_ = clock_.millis();
    return true;
}

GsmOpStatus Sim800Driver::pollSendSms() {
    if (opKind_ != OpKind::SEND_SMS) {
        return GsmOpStatus::IDLE;
    }
    update();
    return opStatus_;
}

void Sim800Driver::failOp(const char* reason) {
    snprintf(lastError_, sizeof(lastError_), "%s", reason ? reason : "Unknown GSM error");
    opStatus_ = GsmOpStatus::FAILED;
    step_ = Step::IDLE;
}

void Sim800Driver::succeedOp() {
    opStatus_ = GsmOpStatus::SUCCEEDED;
    step_ = Step::IDLE;
}

bool Sim800Driver::parseCregStatus(const char* line, int& outStat) {
    if (!line || strncmp(line, "+CREG:", 6) != 0) {
        return false;
    }
    const char* comma = strchr(line + 6, ',');
    if (comma) {
        outStat = atoi(comma + 1);
        return true;
    }
    // Fallback if modem returned single integer "+CREG: <stat>"
    outStat = atoi(line + 6);
    return true;
}

void Sim800Driver::update() {
    if (opStatus_ != GsmOpStatus::IN_PROGRESS) {
        return;
    }

    drainAndParse();
    if (opStatus_ != GsmOpStatus::IN_PROGRESS) {
        return;
    }

    const uint32_t elapsed = clock_.millis() - stepStartMs_;
    switch (step_) {
        case Step::NET_WAIT_AT_OK:
        case Step::NET_WAIT_CREG_RESP:
        case Step::NET_WAIT_CREG_OK:
            if (elapsed >= AppConfig::GSM_CREG_TIMEOUT_MS) {
                failOp("Timeout waiting for SIM800 CREG response");
            }
            break;

        case Step::SMS_WAIT_CMGF_OK:
            if (elapsed >= AppConfig::GSM_AT_TIMEOUT_MS) {
                failOp("Timeout waiting for AT+CMGF=1 OK");
            }
            break;

        case Step::SMS_WAIT_PROMPT:
            if (elapsed >= AppConfig::GSM_PROMPT_TIMEOUT_MS) {
                // Cancel partial AT+CMGS if prompt never came
                serial_.writeByte(0x1B);  // ESC
                failOp("Timeout waiting for '>' SMS prompt");
            }
            break;

        case Step::SMS_WAIT_CMGS_CONFIRM:
        case Step::SMS_WAIT_FINAL_OK:
            if (elapsed >= AppConfig::GSM_SEND_TIMEOUT_MS) {
                failOp("Timeout waiting for +CMGS confirmation");
            }
            break;

        default:
            break;
    }
}

void Sim800Driver::drainAndParse() {
    while (serial_.available() > 0 && opStatus_ == GsmOpStatus::IN_PROGRESS) {
        int raw = serial_.read();
        if (raw < 0) {
            break;
        }
        char ch = static_cast<char>(raw);

        // SIM800L emits '>' (often "> ") without a trailing newline for AT+CMGS
        if (step_ == Step::SMS_WAIT_PROMPT && ch == '>') {
            rxLen_ = 0;
            rxBuf_[0] = '\0';
            serial_.printStr(pendingMessage_);
            serial_.writeByte(0x1A);  // Ctrl+Z
            step_ = Step::SMS_WAIT_CMGS_CONFIRM;
            stepStartMs_ = clock_.millis();
            continue;
        }

        if (ch == '\r' || ch == '\n') {
            if (rxLen_ > 0) {
                rxBuf_[rxLen_] = '\0';
                processLine(rxBuf_);
                rxLen_ = 0;
            }
        } else if (rxLen_ < (RX_BUF_SIZE - 1)) {
            rxBuf_[rxLen_++] = ch;
        } else {
            // Line too long; reset buffer cleanly
            rxLen_ = 0;
        }
    }
}

void Sim800Driver::processLine(const char* line) {
    if (!line || line[0] == '\0') {
        return;
    }

    if (strstr(line, "ERROR") != nullptr) {
        failOp(line);
        return;
    }

    switch (step_) {
        case Step::NET_WAIT_AT_OK:
            if (strcmp(line, "OK") == 0) {
                serial_.printStr("AT+CREG?\r\n");
                step_ = Step::NET_WAIT_CREG_RESP;
                stepStartMs_ = clock_.millis();
            }
            break;

        case Step::NET_WAIT_CREG_RESP: {
            int stat = -1;
            if (parseCregStatus(line, stat)) {
                // 1 = registered home, 5 = registered roaming
                sawCregRegistered_ = (stat == 1 || stat == 5);
                step_ = Step::NET_WAIT_CREG_OK;
            }
            break;
        }

        case Step::NET_WAIT_CREG_OK:
            if (strcmp(line, "OK") == 0) {
                networkRegistered_ = sawCregRegistered_;
                if (networkRegistered_) {
                    succeedOp();
                } else {
                    failOp("SIM not registered on cellular network");
                }
            }
            break;

        case Step::SMS_WAIT_CMGF_OK:
            if (strcmp(line, "OK") == 0) {
                char cmd[48];
                snprintf(cmd, sizeof(cmd), "AT+CMGS=\"%s\"\r\n", pendingPhone_);
                serial_.printStr(cmd);
                step_ = Step::SMS_WAIT_PROMPT;
                stepStartMs_ = clock_.millis();
            }
            break;

        case Step::SMS_WAIT_CMGS_CONFIRM:
            if (strncmp(line, "+CMGS:", 6) == 0) {
                sawCmgsConfirm_ = true;
                step_ = Step::SMS_WAIT_FINAL_OK;
            }
            break;

        case Step::SMS_WAIT_FINAL_OK:
            if (strcmp(line, "OK") == 0) {
                if (sawCmgsConfirm_) {
                    succeedOp();
                } else {
                    failOp("Missing +CMGS confirmation");
                }
            }
            break;

        default:
            break;
    }
}
