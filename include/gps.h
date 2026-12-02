#ifndef GPS_H
#define GPS_H

#include <stdint.h>
#include <stddef.h>
#include "app_config.h"
#include "hal_interfaces.h"

/**
 * Pure C++ NMEA 0183 sentence parser for GGA and RMC sentences.
 * Validates checksums and converts ddmm.mmmm coordinates to decimal degrees.
 */
class NmeaParser {
public:
    explicit NmeaParser(const IClock& clock);

    /**
     * Feed a single byte from the GPS UART stream.
     * Returns true when a complete valid sentence updated the fix state.
     */
    bool feedChar(char ch);

    /**
     * Feed a complete NMEA sentence line (with or without CR/LF).
     * Returns true if valid and parsed as GGA or RMC with fix update.
     */
    bool parseSentence(const char* sentence);

    bool hasLastKnownFix() const { return hasLastKnownFix_; }
    GpsFix getLastKnownFix() const { return lastKnownFix_; }

    /**
     * Returns true if the most recent fix is within maxAgeMs of the current clock.
     */
    bool hasFreshFix(uint32_t maxAgeMs = AppConfig::GPS_FRESH_FIX_MAX_AGE_MS) const;

    uint32_t getFixCount() const { return fixCount_; }
    uint32_t getInvalidChecksumCount() const { return invalidChecksumCount_; }

    static bool verifyChecksum(const char* sentence);
    static bool nmeaCoordToDecimal(const char* coordStr, const char* hemiStr, bool isLat, double& outDeg);

private:
    bool parseGga(char* fields[], int fieldCount);
    bool parseRmc(char* fields[], int fieldCount);
    void recordValidFix(double lat, double lon, uint8_t sats, float hdop);

    static constexpr size_t LINE_BUF_SIZE = 128;

    const IClock& clock_;
    char lineBuf_[LINE_BUF_SIZE];
    size_t lineLen_ = 0;

    bool hasLastKnownFix_ = false;
    GpsFix lastKnownFix_;
    uint32_t fixCount_ = 0;
    uint32_t invalidChecksumCount_ = 0;
};

/**
 * IGpsDriver wrapper around NmeaParser.
 */
class GpsTracker : public IGpsDriver {
public:
    explicit GpsTracker(const IClock& clock);

    void feedChar(char ch);
    bool parseSentence(const char* sentence);

    void update() override {}
    bool hasCurrentFix() const override;
    bool hasLastKnownFix() const override { return parser_.hasLastKnownFix(); }
    GpsFix getLastKnownFix() const override { return parser_.getLastKnownFix(); }
    uint32_t getFixCount() const override { return parser_.getFixCount(); }

    const NmeaParser& parser() const { return parser_; }

private:
    NmeaParser parser_;
};

#endif  // GPS_H
