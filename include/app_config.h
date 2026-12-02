#ifndef APP_CONFIG_H
#define APP_CONFIG_H

#include <stdint.h>
#include <stddef.h>

namespace AppConfig {

// ============================================================================
// Pin Assignments (ESP32 DevKit v1)
// Note: GPIOs 34-39 are input-only and lack internal pull-ups on ESP32,
// so the panic button uses GPIO 32 (which supports INPUT_PULLUP).
// ============================================================================
constexpr int PIN_PANIC_BUTTON   = 32;  // Active-low momentary switch (INPUT_PULLUP)
constexpr int PIN_BUZZER         = 25;  // Active buzzer via NPN/MOSFET driver
constexpr int PIN_STATUS_LED     = 2;   // Onboard/external status LED (active HIGH)
constexpr int PIN_BATTERY_ADC    = 34;  // Optional ADC1_CH6 voltage-divider input

// SIM800L GSM Module (UART1)
constexpr int PIN_GSM_RX         = 26;  // ESP32 RX <- SIM800L TX
constexpr int PIN_GSM_TX         = 27;  // ESP32 TX -> SIM800L RX (use level shifter/divider)

// NEO-6M GPS Module (UART2)
constexpr int PIN_GPS_RX         = 16;  // ESP32 RX <- NEO-6M TX
constexpr int PIN_GPS_TX         = 17;  // ESP32 TX -> NEO-6M RX

// ============================================================================
// Serial & UART Baud Rates
// ============================================================================
constexpr uint32_t USB_SERIAL_BAUD = 115200;
constexpr uint32_t GSM_UART_BAUD   = 9600;
constexpr uint32_t GPS_UART_BAUD   = 9600;

// ============================================================================
// Button & Buzzer Timings (milliseconds)
// ============================================================================
constexpr uint32_t BUTTON_DEBOUNCE_MS      = 50;
constexpr uint32_t BUTTON_LONG_PRESS_MS    = 1500;
constexpr uint32_t ALERT_BUZZER_TIMEOUT_MS = 60000;
constexpr uint32_t BUZZER_PULSE_ON_MS      = 400;
constexpr uint32_t BUZZER_PULSE_OFF_MS     = 200;

// ============================================================================
// GPS Timeouts & Validity
// ============================================================================
constexpr uint32_t GPS_ACQUIRE_TIMEOUT_MS  = 30000;
constexpr uint32_t GPS_FRESH_FIX_MAX_AGE_MS = 10000;

// ============================================================================
// GSM / SIM800L AT Command Timeouts & Retries
// ============================================================================
constexpr uint32_t GSM_AT_TIMEOUT_MS       = 2000;
constexpr uint32_t GSM_CREG_TIMEOUT_MS     = 3000;
constexpr uint32_t GSM_PROMPT_TIMEOUT_MS   = 5000;
constexpr uint32_t GSM_SEND_TIMEOUT_MS     = 30000;
constexpr uint32_t GSM_CREG_RETRY_DELAY_MS = 2000;
constexpr uint8_t  GSM_CREG_MAX_RETRIES    = 5;
constexpr uint8_t  GSM_SMS_MAX_ATTEMPTS    = 3;  // Initial try + up to 2 retries, or 3 total attempts

// ============================================================================
// Contacts & Security Configuration
// ============================================================================
constexpr size_t   MAX_EMERGENCY_CONTACTS  = 10;
constexpr size_t   MAX_PHONE_LEN           = 24;
constexpr size_t   MIN_PHONE_LEN           = 7;
constexpr size_t   MIN_PIN_LEN             = 4;
constexpr size_t   MAX_PIN_LEN             = 12;
constexpr char     NVS_NAMESPACE[]         = "safety_cfg";

// ============================================================================
// Optional Low-Battery Monitor (Voltage Divider -> GPIO 34)
// Example divider: R1 = 100k (BAT+ to ADC), R2 = 100k (ADC to GND) => ratio 2.0
// ============================================================================
constexpr bool     ENABLE_BATTERY_MONITOR  = true;
constexpr float    BATTERY_DIVIDER_RATIO   = 2.0f;
constexpr float    BATTERY_ADC_REF_VOLTS   = 3.3f;
constexpr int      BATTERY_ADC_MAX_COUNTS  = 4095;
constexpr float    BATTERY_LOW_VOLTS       = 3.45f;
constexpr uint32_t BATTERY_POLL_MS         = 10000;

}  // namespace AppConfig

#endif  // APP_CONFIG_H
