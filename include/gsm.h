#ifndef GSM_H
#define GSM_H

#include <stdint.h>
#include <stddef.h>
#include "app_config.h"
#include "hal_interfaces.h"

/**
 * Minimal serial stream abstraction for SIM800L UART so the AT driver can be
 * unit-tested on a host machine without ESP32 HardwareSerial.
 */
class ISerialStream {
public:
    virtual ~ISerialStream() = default;
    virtual int available() = 0;
    virtual int read() = 0;
    virtual size_t writeByte(uint8_t b) = 0;
    virtual size_t printStr(const char* str) = 0;
};

/**
 * Non-blocking SIM800L AT command driver over UART.
 * Supports AT+CREG? registration checks and AT+CMGF=1 / AT+CMGS SMS transmission.
 */
class Sim800Driver : public IGsmDriver {
public:
    Sim800Driver(const IClock& clock, ISerialStream& serial);

    void update() override;

    bool startNetworkCheck() override;
    GsmOpStatus pollNetworkCheck() override;
    bool isNetworkRegistered() const override { return networkRegistered_; }

    bool startSendSms(const char* phoneNumber, const char* message) override;
    GsmOpStatus pollSendSms() override;
    const char* lastError() const override { return lastError_; }

private:
    enum class OpKind {
        NONE,
        CHECK_NETWORK,
        SEND_SMS
    };

    enum class Step {
        IDLE,
        NET_SEND_AT,
        NET_WAIT_AT_OK,
        NET_SEND_CREG,
        NET_WAIT_CREG_RESP,
        NET_WAIT_CREG_OK,
        SMS_SEND_CMGF,
        SMS_WAIT_CMGF_OK,
        SMS_SEND_CMGS_CMD,
        SMS_WAIT_PROMPT,
        SMS_SEND_BODY,
        SMS_WAIT_CMGS_CONFIRM,
        SMS_WAIT_FINAL_OK
    };

    void drainAndParse();
    void processLine(const char* line);
    void failOp(const char* reason);
    void succeedOp();
    void flushInput();

    static bool parseCregStatus(const char* line, int& outStat);

    const IClock& clock_;
    ISerialStream& serial_;

    OpKind opKind_ = OpKind::NONE;
    Step step_ = Step::IDLE;
    GsmOpStatus opStatus_ = GsmOpStatus::IDLE;

    uint32_t stepStartMs_ = 0;
    bool networkRegistered_ = false;
    bool sawCregRegistered_ = false;
    bool sawCmgsConfirm_ = false;

    const char* pendingPhone_ = nullptr;
    const char* pendingMessage_ = nullptr;

    static constexpr size_t RX_BUF_SIZE = 160;
    char rxBuf_[RX_BUF_SIZE];
    size_t rxLen_ = 0;
    char lastError_[64];
};

#endif  // GSM_H
