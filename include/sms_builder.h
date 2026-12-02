#ifndef SMS_BUILDER_H
#define SMS_BUILDER_H

#include <stddef.h>
#include <stdint.h>
#include "hal_interfaces.h"

/**
 * Formats emergency alert and cancellation SMS payloads into caller-provided buffers.
 */
class SmsBuilder {
public:
    static constexpr size_t MAX_SMS_LEN = 320;

    /**
     * Format decimal degrees to fixed 6-decimal-place string (e.g., "37.774900").
     */
    static bool formatCoordinate(double value, char* outBuf, size_t outBufSize);

    /**
     * Format elapsed milliseconds into a human-readable string (e.g., "45s", "2m 15s", "1h 05m 02s").
     */
    static void formatElapsed(uint32_t elapsedMs, char* outBuf, size_t outBufSize);

    /**
     * Build the emergency SMS according to the exact specification.
     */
    static bool buildEmergencySms(bool hasFreshFix,
                                  bool hasLastKnownFix,
                                  const GpsFix& lastKnownFix,
                                  uint32_t nowMs,
                                  char* outBuf,
                                  size_t outBufSize);

    /**
     * Build the follow-up cancellation SMS sent when the user cancels after an alert.
     */
    static bool buildCancelledSms(char* outBuf, size_t outBufSize);
};

#endif  // SMS_BUILDER_H
