#ifndef CONFIG_STORE_H
#define CONFIG_STORE_H

#include <stddef.h>
#include <stdint.h>
#include "app_config.h"
#include "hal_interfaces.h"

/**
 * Abstract key-value persistence backend (ESP32 Preferences/NVS in production,
 * in-memory map in host-side unit tests).
 */
class IKvStore {
public:
    virtual ~IKvStore() = default;
    virtual bool getString(const char* key, char* outBuf, size_t outBufSize) const = 0;
    virtual bool putString(const char* key, const char* value) = 0;
    virtual bool removeKey(const char* key) = 0;
};

/**
 * Manages up to MAX_EMERGENCY_CONTACTS phone numbers and a user-configured PIN
 * persisted via IKvStore. No phone numbers or PINs are hardcoded.
 */
class ContactConfigManager : public IContactStore {
public:
    explicit ContactConfigManager(IKvStore& kvStore);

    void load();

    // IContactStore
    size_t count() const override { return count_; }
    bool get(size_t index, char* outBuf, size_t outBufSize) const override;

    // PIN management (salted FNV-1a hash persisted in NVS)
    bool hasPin() const { return hasPin_; }
    bool setInitialPin(const char* newPin, uint32_t saltSeed);
    bool changePin(const char* oldPin, const char* newPin, uint32_t saltSeed);
    bool verifyPin(const char* pin) const;

    // Contact CRUD
    bool addContact(const char* phone);
    bool removeContact(const char* phoneOrOneBasedIndex);
    void clearContacts();

    static bool isValidPhone(const char* phone);
    static bool isValidPin(const char* pin);

private:
    void saveContacts();
    void computePinHash(const char* saltHex, const char* pin, char* outHex, size_t outSize) const;

    IKvStore& kv_;
    char contacts_[AppConfig::MAX_EMERGENCY_CONTACTS][AppConfig::MAX_PHONE_LEN + 1];
    size_t count_ = 0;

    bool hasPin_ = false;
    char pinSalt_[17];
    char pinHash_[17];
};

/**
 * Parses and executes PIN-protected USB serial configuration commands:
 *   SETPIN <new_pin>              (first-time setup when no PIN exists)
 *   SETPIN <old_pin> <new_pin>    (change existing PIN)
 *   ADD <pin> <phone>
 *   REMOVE <pin> <phone_or_index>
 *   LIST <pin>
 *   CLEAR <pin>
 *   STATUS
 *   HELP
 */
class SerialCommandHandler {
public:
    using OutputFn = void (*)(const char* line);

    SerialCommandHandler(ContactConfigManager& config,
                         OutputFn outFn,
                         uint32_t (*saltGenFn)() = nullptr);

    void feedChar(char ch);
    void processLine(const char* line);

private:
    void emit(const char* line) const;
    static int tokenize(char* line, char* tokens[], int maxTokens);

    ContactConfigManager& config_;
    OutputFn outFn_;
    uint32_t (*saltGenFn_)();

    static constexpr size_t CMD_BUF_SIZE = 128;
    char cmdBuf_[CMD_BUF_SIZE];
    size_t cmdLen_ = 0;
};

#endif  // CONFIG_STORE_H
