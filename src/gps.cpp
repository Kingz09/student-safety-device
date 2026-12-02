#include "gps.h"

#include <ctype.h>
#include <stdlib.h>
#include <string.h>

NmeaParser::NmeaParser(const IClock& clock) : clock_(clock) {
    memset(lineBuf_, 0, sizeof(lineBuf_));
}

bool NmeaParser::feedChar(char ch) {
    if (ch == '$') {
        lineLen_ = 0;
        lineBuf_[lineLen_++] = ch;
        return false;
    }

    if (ch == '\r' || ch == '\n') {
        if (lineLen_ == 0) {
            return false;
        }
        lineBuf_[lineLen_] = '\0';
        bool updated = parseSentence(lineBuf_);
        lineLen_ = 0;
        return updated;
    }

    if (lineLen_ > 0 && lineLen_ < (LINE_BUF_SIZE - 1)) {
        lineBuf_[lineLen_++] = ch;
    } else if (lineLen_ >= (LINE_BUF_SIZE - 1)) {
        // Overflow: discard until next '$'
        lineLen_ = 0;
    }
    return false;
}

bool NmeaParser::verifyChecksum(const char* sentence) {
    if (!sentence || sentence[0] != '$') {
        return false;
    }

    const char* star = strchr(sentence, '*');
    if (!star || star[1] == '\0' || star[2] == '\0') {
        return false;
    }

    uint8_t computed = 0;
    for (const char* p = sentence + 1; p < star; ++p) {
        computed ^= static_cast<uint8_t>(*p);
    }

    auto hexVal = [](char c) -> int {
        if (c >= '0' && c <= '9') return c - '0';
        c = static_cast<char>(toupper(static_cast<unsigned char>(c)));
        if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
        return -1;
    };

    int hi = hexVal(star[1]);
    int lo = hexVal(star[2]);
    if (hi < 0 || lo < 0) {
        return false;
    }

    uint8_t expected = static_cast<uint8_t>((hi << 4) | lo);
    return computed == expected;
}

bool NmeaParser::nmeaCoordToDecimal(const char* coordStr, const char* hemiStr, bool isLat, double& outDeg) {
    if (!coordStr || !hemiStr || coordStr[0] == '\0' || hemiStr[0] == '\0') {
        return false;
    }

    char hemi = static_cast<char>(toupper(static_cast<unsigned char>(hemiStr[0])));
    if (isLat) {
        if (hemi != 'N' && hemi != 'S') return false;
    } else {
        if (hemi != 'E' && hemi != 'W') return false;
    }

    char* endPtr = nullptr;
    double raw = strtod(coordStr, &endPtr);
    if (endPtr == coordStr || raw < 0.0) {
        return false;
    }

    // NMEA format: ddmm.mmmm (lat) or dddmm.mmmm (lon)
    int degrees = static_cast<int>(raw / 100.0);
    double minutes = raw - (degrees * 100.0);
    if (minutes < 0.0 || minutes >= 60.0) {
        return false;
    }

    double decimal = static_cast<double>(degrees) + (minutes / 60.0);
    if (isLat && decimal > 90.0) return false;
    if (!isLat && decimal > 180.0) return false;

    if (hemi == 'S' || hemi == 'W') {
        decimal = -decimal;
    }
    outDeg = decimal;
    return true;
}

bool NmeaParser::parseSentence(const char* sentence) {
    if (!verifyChecksum(sentence)) {
        if (sentence && sentence[0] == '$') {
            ++invalidChecksumCount_;
        }
        return false;
    }

    char work[LINE_BUF_SIZE];
    strncpy(work, sentence, sizeof(work) - 1);
    work[sizeof(work) - 1] = '\0';

    char* star = strchr(work, '*');
    if (star) {
        *star = '\0';
    }

    // Split comma-separated fields manually so empty fields are preserved
    char* fields[24];
    int fieldCount = 0;
    char* cursor = work + 1;  // skip '$'
    fields[fieldCount++] = cursor;
    while (*cursor != '\0' && fieldCount < 24) {
        if (*cursor == ',') {
            *cursor = '\0';
            fields[fieldCount++] = cursor + 1;
        }
        ++cursor;
    }

    if (fieldCount < 1 || strlen(fields[0]) < 5) {
        return false;
    }

    const char* talkerAndType = fields[0];
    const char* type = talkerAndType + 2;  // e.g. GGA or RMC from GP/GN/GL

    if (strcmp(type, "GGA") == 0) {
        return parseGga(fields, fieldCount);
    }
    if (strcmp(type, "RMC") == 0) {
        return parseRmc(fields, fieldCount);
    }
    return false;
}

bool NmeaParser::parseGga(char* fields[], int fieldCount) {
    // $xxGGA,time,lat,NS,lon,EW,quality,numSV,HDOP,alt,...
    if (fieldCount < 9) {
        return false;
    }

    int quality = atoi(fields[6]);
    if (quality <= 0) {
        return false;
    }

    double lat = 0.0;
    double lon = 0.0;
    if (!nmeaCoordToDecimal(fields[2], fields[3], true, lat)) {
        return false;
    }
    if (!nmeaCoordToDecimal(fields[4], fields[5], false, lon)) {
        return false;
    }

    uint8_t sats = static_cast<uint8_t>(atoi(fields[7]));
    float hdop = (fields[8][0] != '\0') ? static_cast<float>(atof(fields[8])) : 99.9f;
    recordValidFix(lat, lon, sats, hdop);
    return true;
}

bool NmeaParser::parseRmc(char* fields[], int fieldCount) {
    // $xxRMC,time,status,lat,NS,lon,EW,spd,cog,date,...
    if (fieldCount < 7) {
        return false;
    }

    char status = static_cast<char>(toupper(static_cast<unsigned char>(fields[2][0])));
    if (status != 'A') {
        return false;
    }

    double lat = 0.0;
    double lon = 0.0;
    if (!nmeaCoordToDecimal(fields[3], fields[4], true, lat)) {
        return false;
    }
    if (!nmeaCoordToDecimal(fields[5], fields[6], false, lon)) {
        return false;
    }

    // Preserve previous sat count / hdop if RMC doesn't carry them
    recordValidFix(lat, lon, lastKnownFix_.satellites, lastKnownFix_.hdop);
    return true;
}

void NmeaParser::recordValidFix(double lat, double lon, uint8_t sats, float hdop) {
    hasLastKnownFix_ = true;
    lastKnownFix_.valid = true;
    lastKnownFix_.latitude = lat;
    lastKnownFix_.longitude = lon;
    lastKnownFix_.fixTimestampMs = clock_.millis();
    lastKnownFix_.satellites = sats;
    lastKnownFix_.hdop = hdop;
    ++fixCount_;
}

bool NmeaParser::hasFreshFix(uint32_t maxAgeMs) const {
    if (!hasLastKnownFix_) {
        return false;
    }
    return (clock_.millis() - lastKnownFix_.fixTimestampMs) <= maxAgeMs;
}

GpsTracker::GpsTracker(const IClock& clock) : parser_(clock) {}

void GpsTracker::feedChar(char ch) {
    parser_.feedChar(ch);
}

bool GpsTracker::parseSentence(const char* sentence) {
    return parser_.parseSentence(sentence);
}

bool GpsTracker::hasCurrentFix() const {
    return parser_.hasFreshFix(AppConfig::GPS_FRESH_FIX_MAX_AGE_MS);
}
