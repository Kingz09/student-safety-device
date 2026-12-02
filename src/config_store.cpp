#include "config_store.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

namespace {
constexpr char KEY_COUNT[] = "cnt";
constexpr char KEY_PIN_SALT[] = "psalt";
constexpr char KEY_PIN_HASH[] = "phash";

void contactKey(size_t idx, char* out, size_t outSize) {
    snprintf(out, outSize, "c%u", static_cast<unsigned>(idx));
}
}  // namespace

ContactConfigManager::ContactConfigManager(IKvStore& kvStore) : kv_(kvStore) {
    memset(contacts_, 0, sizeof(contacts_));
    memset(pinSalt_, 0, sizeof(pinSalt_));
    memset(pinHash_, 0, sizeof(pinHash_));
}

void ContactConfigManager::load() {
    char buf[32] = {0};
    count_ = 0;

    if (kv_.getString(KEY_COUNT, buf, sizeof(buf))) {
        unsigned long rawCount = strtoul(buf, nullptr, 10);
        if (rawCount > AppConfig::MAX_EMERGENCY_CONTACTS) {
            rawCount = AppConfig::MAX_EMERGENCY_CONTACTS;
        }
        for (size_t i = 0; i < rawCount; ++i) {
            char key[8];
            contactKey(i, key, sizeof(key));
            char numBuf[AppConfig::MAX_PHONE_LEN + 1] = {0};
            if (kv_.getString(key, numBuf, sizeof(numBuf)) && isValidPhone(numBuf)) {
                snprintf(contacts_[count_], sizeof(contacts_[count_]), "%s", numBuf);
                ++count_;
            }
        }
    }

    hasPin_ = kv_.getString(KEY_PIN_SALT, pinSalt_, sizeof(pinSalt_)) &&
              kv_.getString(KEY_PIN_HASH, pinHash_, sizeof(pinHash_)) &&
              pinSalt_[0] != '\0' && pinHash_[0] != '\0';
}

bool ContactConfigManager::get(size_t index, char* outBuf, size_t outBufSize) const {
    if (index >= count_ || !outBuf || outBufSize == 0) {
        return false;
    }
    snprintf(outBuf, outBufSize, "%s", contacts_[index]);
    return true;
}

bool ContactConfigManager::isValidPhone(const char* phone) {
    if (!phone) {
        return false;
    }
    size_t len = strlen(phone);
    if (len < AppConfig::MIN_PHONE_LEN || len > AppConfig::MAX_PHONE_LEN) {
        return false;
    }
    size_t start = 0;
    if (phone[0] == '+') {
        start = 1;
        if (len - 1 < AppConfig::MIN_PHONE_LEN) {
            return false;
        }
    }
    for (size_t i = start; i < len; ++i) {
        if (!isdigit(static_cast<unsigned char>(phone[i]))) {
            return false;
        }
    }
    return true;
}

bool ContactConfigManager::isValidPin(const char* pin) {
    if (!pin) {
        return false;
    }
    size_t len = strlen(pin);
    if (len < AppConfig::MIN_PIN_LEN || len > AppConfig::MAX_PIN_LEN) {
        return false;
    }
    for (size_t i = 0; i < len; ++i) {
        if (!isdigit(static_cast<unsigned char>(pin[i]))) {
            return false;
        }
    }
    return true;
}

void ContactConfigManager::computePinHash(const char* saltHex,
                                          const char* pin,
                                          char* outHex,
                                          size_t outSize) const {
    // 64-bit FNV-1a over "<salt>:<pin>"
    uint64_t hash = 14695981039346656037ULL;
    auto feed = [&hash](const char* s) {
        for (const char* p = s; *p != '\0'; ++p) {
            hash ^= static_cast<uint8_t>(*p);
            hash *= 1099511628211ULL;
        }
    };
    feed(saltHex);
    feed(":");
    feed(pin);
    snprintf(outHex, outSize, "%016llx", static_cast<unsigned long long>(hash));
}

bool ContactConfigManager::setInitialPin(const char* newPin, uint32_t saltSeed) {
    if (hasPin_ || !isValidPin(newPin)) {
        return false;
    }
    snprintf(pinSalt_, sizeof(pinSalt_), "%08lx", static_cast<unsigned long>(saltSeed));
    computePinHash(pinSalt_, newPin, pinHash_, sizeof(pinHash_));
    if (!kv_.putString(KEY_PIN_SALT, pinSalt_) || !kv_.putString(KEY_PIN_HASH, pinHash_)) {
        return false;
    }
    hasPin_ = true;
    return true;
}

bool ContactConfigManager::changePin(const char* oldPin, const char* newPin, uint32_t saltSeed) {
    if (!hasPin_ || !verifyPin(oldPin) || !isValidPin(newPin)) {
        return false;
    }
    snprintf(pinSalt_, sizeof(pinSalt_), "%08lx", static_cast<unsigned long>(saltSeed));
    computePinHash(pinSalt_, newPin, pinHash_, sizeof(pinHash_));
    return kv_.putString(KEY_PIN_SALT, pinSalt_) && kv_.putString(KEY_PIN_HASH, pinHash_);
}

bool ContactConfigManager::verifyPin(const char* pin) const {
    if (!hasPin_ || !pin) {
        return false;
    }
    char candidate[17] = {0};
    computePinHash(pinSalt_, pin, candidate, sizeof(candidate));
    // Constant-time comparison
    uint8_t diff = 0;
    for (size_t i = 0; i < 16; ++i) {
        diff |= static_cast<uint8_t>(candidate[i] ^ pinHash_[i]);
    }
    return diff == 0;
}

bool ContactConfigManager::addContact(const char* phone) {
    if (!isValidPhone(phone) || count_ >= AppConfig::MAX_EMERGENCY_CONTACTS) {
        return false;
    }
    for (size_t i = 0; i < count_; ++i) {
        if (strcmp(contacts_[i], phone) == 0) {
            return false;  // Duplicate
        }
    }
    snprintf(contacts_[count_], sizeof(contacts_[count_]), "%s", phone);
    ++count_;
    saveContacts();
    return true;
}

bool ContactConfigManager::removeContact(const char* phoneOrOneBasedIndex) {
    if (!phoneOrOneBasedIndex || count_ == 0) {
        return false;
    }

    size_t targetIdx = count_;
    // Check exact phone match first
    for (size_t i = 0; i < count_; ++i) {
        if (strcmp(contacts_[i], phoneOrOneBasedIndex) == 0) {
            targetIdx = i;
            break;
        }
    }

    // Otherwise check 1-based index (e.g., "1".."10")
    if (targetIdx == count_) {
        bool allDigits = true;
        for (const char* p = phoneOrOneBasedIndex; *p != '\0'; ++p) {
            if (!isdigit(static_cast<unsigned char>(*p))) {
                allDigits = false;
                break;
            }
        }
        if (allDigits && phoneOrOneBasedIndex[0] != '\0') {
            unsigned long idx = strtoul(phoneOrOneBasedIndex, nullptr, 10);
            if (idx >= 1 && idx <= count_) {
                targetIdx = static_cast<size_t>(idx - 1);
            }
        }
    }

    if (targetIdx >= count_) {
        return false;
    }

    for (size_t i = targetIdx; i + 1 < count_; ++i) {
        snprintf(contacts_[i], sizeof(contacts_[i]), "%s", contacts_[i + 1]);
    }
    --count_;
    contacts_[count_][0] = '\0';
    saveContacts();
    return true;
}

void ContactConfigManager::clearContacts() {
    for (size_t i = 0; i < AppConfig::MAX_EMERGENCY_CONTACTS; ++i) {
        contacts_[i][0] = '\0';
    }
    count_ = 0;
    saveContacts();
}

void ContactConfigManager::saveContacts() {
    char cntBuf[12];
    snprintf(cntBuf, sizeof(cntBuf), "%u", static_cast<unsigned>(count_));
    kv_.putString(KEY_COUNT, cntBuf);

    for (size_t i = 0; i < AppConfig::MAX_EMERGENCY_CONTACTS; ++i) {
        char key[8];
        contactKey(i, key, sizeof(key));
        if (i < count_) {
            kv_.putString(key, contacts_[i]);
        } else {
            kv_.removeKey(key);
        }
    }
}

SerialCommandHandler::SerialCommandHandler(ContactConfigManager& config,
                                           OutputFn outFn,
                                           uint32_t (*saltGenFn)())
    : config_(config), outFn_(outFn), saltGenFn_(saltGenFn) {
    memset(cmdBuf_, 0, sizeof(cmdBuf_));
}

void SerialCommandHandler::emit(const char* line) const {
    if (outFn_) {
        outFn_(line);
    }
}

void SerialCommandHandler::feedChar(char ch) {
    if (ch == '\r' || ch == '\n') {
        if (cmdLen_ > 0) {
            cmdBuf_[cmdLen_] = '\0';
            processLine(cmdBuf_);
            cmdLen_ = 0;
        }
        return;
    }
    if (cmdLen_ < (CMD_BUF_SIZE - 1)) {
        cmdBuf_[cmdLen_++] = ch;
    } else {
        cmdLen_ = 0;
        emit("ERR: Command too long");
    }
}

int SerialCommandHandler::tokenize(char* line, char* tokens[], int maxTokens) {
    int count = 0;
    char* p = line;
    while (*p != '\0' && count < maxTokens) {
        while (*p != '\0' && isspace(static_cast<unsigned char>(*p))) {
            ++p;
        }
        if (*p == '\0') {
            break;
        }
        tokens[count++] = p;
        while (*p != '\0' && !isspace(static_cast<unsigned char>(*p))) {
            ++p;
        }
        if (*p != '\0') {
            *p = '\0';
            ++p;
        }
    }
    return count;
}

void SerialCommandHandler::processLine(const char* line) {
    if (!line || line[0] == '\0') {
        return;
    }

    char work[CMD_BUF_SIZE];
    snprintf(work, sizeof(work), "%s", line);

    char* tokens[4] = {nullptr};
    int ntok = tokenize(work, tokens, 4);
    if (ntok == 0) {
        return;
    }

    // Uppercase command verb in-place
    for (char* p = tokens[0]; *p != '\0'; ++p) {
        *p = static_cast<char>(toupper(static_cast<unsigned char>(*p)));
    }

    const char* cmd = tokens[0];
    uint32_t salt = saltGenFn_ ? saltGenFn_() : 0x5A3C9E17UL;

    if (strcmp(cmd, "HELP") == 0) {
        emit("Commands:");
        emit("  SETPIN <new_pin>              (initial setup, 4-12 digits)");
        emit("  SETPIN <old_pin> <new_pin>    (change existing PIN)");
        emit("  ADD <pin> <phone>             (e.g. ADD 1234 +15551234567)");
        emit("  REMOVE <pin> <phone|index>");
        emit("  LIST <pin>");
        emit("  CLEAR <pin>");
        emit("  STATUS");
        return;
    }

    if (strcmp(cmd, "STATUS") == 0) {
        char msg[80];
        snprintf(msg, sizeof(msg), "PIN=%s Contacts=%u/%u",
                 config_.hasPin() ? "SET" : "UNSET",
                 static_cast<unsigned>(config_.count()),
                 static_cast<unsigned>(AppConfig::MAX_EMERGENCY_CONTACTS));
        emit(msg);
        return;
    }

    if (strcmp(cmd, "SETPIN") == 0) {
        if (!config_.hasPin()) {
            if (ntok != 2) {
                emit("ERR: Usage: SETPIN <new_pin> (4-12 digits)");
                return;
            }
            if (config_.setInitialPin(tokens[1], salt)) {
                emit("OK: PIN configured");
            } else {
                emit("ERR: Invalid PIN (must be 4-12 digits)");
            }
        } else {
            if (ntok != 3) {
                emit("ERR: Usage: SETPIN <old_pin> <new_pin>");
                return;
            }
            if (config_.changePin(tokens[1], tokens[2], salt)) {
                emit("OK: PIN updated");
            } else {
                emit("ERR: Invalid old PIN or invalid new PIN format");
            }
        }
        return;
    }

    if (!config_.hasPin()) {
        emit("ERR: No PIN configured. Run SETPIN <new_pin> first.");
        return;
    }

    if (ntok < 2 || !config_.verifyPin(tokens[1])) {
        emit("ERR: Invalid PIN");
        return;
    }

    if (strcmp(cmd, "ADD") == 0) {
        if (ntok != 3) {
            emit("ERR: Usage: ADD <pin> <phone>");
            return;
        }
        if (config_.addContact(tokens[2])) {
            char msg[64];
            snprintf(msg, sizeof(msg), "OK: Added %s (%u/%u)",
                     tokens[2],
                     static_cast<unsigned>(config_.count()),
                     static_cast<unsigned>(AppConfig::MAX_EMERGENCY_CONTACTS));
            emit(msg);
        } else {
            emit("ERR: Could not add contact (invalid format, duplicate, or list full)");
        }
        return;
    }

    if (strcmp(cmd, "REMOVE") == 0) {
        if (ntok != 3) {
            emit("ERR: Usage: REMOVE <pin> <phone|index>");
            return;
        }
        if (config_.removeContact(tokens[2])) {
            emit("OK: Contact removed");
        } else {
            emit("ERR: Contact not found");
        }
        return;
    }

    if (strcmp(cmd, "LIST") == 0) {
        char msg[64];
        snprintf(msg, sizeof(msg), "Contacts (%u/%u):",
                 static_cast<unsigned>(config_.count()),
                 static_cast<unsigned>(AppConfig::MAX_EMERGENCY_CONTACTS));
        emit(msg);
        for (size_t i = 0; i < config_.count(); ++i) {
            char num[AppConfig::MAX_PHONE_LEN + 1];
            if (config_.get(i, num, sizeof(num))) {
                snprintf(msg, sizeof(msg), "  %u: %s", static_cast<unsigned>(i + 1), num);
                emit(msg);
            }
        }
        return;
    }

    if (strcmp(cmd, "CLEAR") == 0) {
        config_.clearContacts();
        emit("OK: All contacts cleared");
        return;
    }

    emit("ERR: Unknown command. Type HELP.");
}
