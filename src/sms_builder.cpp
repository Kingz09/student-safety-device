#include "sms_builder.h"

#include <math.h>
#include <stdio.h>

bool SmsBuilder::formatCoordinate(double value, char* outBuf, size_t outBufSize) {
    if (!outBuf || outBufSize == 0 || isnan(value) || isinf(value)) {
        return false;
    }
    int written = snprintf(outBuf, outBufSize, "%.6f", value);
    return written > 0 && static_cast<size_t>(written) < outBufSize;
}

void SmsBuilder::formatElapsed(uint32_t elapsedMs, char* outBuf, size_t outBufSize) {
    if (!outBuf || outBufSize == 0) {
        return;
    }
    uint32_t totalSec = elapsedMs / 1000U;
    uint32_t hours = totalSec / 3600U;
    uint32_t minutes = (totalSec % 3600U) / 60U;
    uint32_t seconds = totalSec % 60U;

    if (hours > 0) {
        snprintf(outBuf, outBufSize, "%luh %02lum %02lus",
                 static_cast<unsigned long>(hours),
                 static_cast<unsigned long>(minutes),
                 static_cast<unsigned long>(seconds));
    } else if (minutes > 0) {
        snprintf(outBuf, outBufSize, "%lum %02lus",
                 static_cast<unsigned long>(minutes),
                 static_cast<unsigned long>(seconds));
    } else {
        snprintf(outBuf, outBufSize, "%lus", static_cast<unsigned long>(seconds));
    }
}

bool SmsBuilder::buildEmergencySms(bool hasFreshFix,
                                   bool hasLastKnownFix,
                                   const GpsFix& lastKnownFix,
                                   uint32_t nowMs,
                                   char* outBuf,
                                   size_t outBufSize) {
    if (!outBuf || outBufSize == 0) {
        return false;
    }

    if (hasFreshFix && lastKnownFix.valid) {
        char latStr[24];
        char lonStr[24];
        if (!formatCoordinate(lastKnownFix.latitude, latStr, sizeof(latStr)) ||
            !formatCoordinate(lastKnownFix.longitude, lonStr, sizeof(lonStr))) {
            return false;
        }
        int written = snprintf(
            outBuf,
            outBufSize,
            "EMERGENCY! A student has activated the panic button and needs immediate assistance.\n"
            "Latitude: %s\n"
            "Longitude: %s\n"
            "Location: https://maps.google.com/?q=%s,%s\n"
            "Please respond immediately.",
            latStr, lonStr, latStr, lonStr);
        return written > 0 && static_cast<size_t>(written) < outBufSize;
    }

    if (hasLastKnownFix && lastKnownFix.valid) {
        char elapsedStr[32];
        char latStr[24];
        char lonStr[24];
        uint32_t elapsedMs = (nowMs >= lastKnownFix.fixTimestampMs)
                                 ? (nowMs - lastKnownFix.fixTimestampMs)
                                 : 0U;
        formatElapsed(elapsedMs, elapsedStr, sizeof(elapsedStr));
        formatCoordinate(lastKnownFix.latitude, latStr, sizeof(latStr));
        formatCoordinate(lastKnownFix.longitude, lonStr, sizeof(lonStr));

        int written = snprintf(
            outBuf,
            outBufSize,
            "EMERGENCY! A student has activated the panic button and needs immediate assistance.\n"
            "Location: unavailable (no GPS fix)\n"
            "Time since last fix: %s (last known: %s, %s)\n"
            "Please respond immediately.",
            elapsedStr, latStr, lonStr);
        return written > 0 && static_cast<size_t>(written) < outBufSize;
    }

    int written = snprintf(
        outBuf,
        outBufSize,
        "EMERGENCY! A student has activated the panic button and needs immediate assistance.\n"
        "Location: unavailable (no GPS fix)\n"
        "Please respond immediately.");
    return written > 0 && static_cast<size_t>(written) < outBufSize;
}

bool SmsBuilder::buildCancelledSms(char* outBuf, size_t outBufSize) {
    if (!outBuf || outBufSize == 0) {
        return false;
    }
    int written = snprintf(
        outBuf,
        outBufSize,
        "Alert cancelled: The student has cancelled the previous panic alert.");
    return written > 0 && static_cast<size_t>(written) < outBufSize;
}
