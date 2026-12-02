/**
 * Per-device sliding window rate limiter.
 */
class DeviceRateLimiter {
  constructor(maxRequests, windowMs) {
    this.maxRequests = maxRequests;
    this.windowMs = windowMs;
    this.buckets = new Map();
  }

  check(deviceId, nowMs = Date.now()) {
    const cutoff = nowMs - this.windowMs;
    let timestamps = this.buckets.get(deviceId);
    if (!timestamps) {
      timestamps = [];
      this.buckets.set(deviceId, timestamps);
    }
    while (timestamps.length > 0 && timestamps[0] <= cutoff) {
      timestamps.shift();
    }
    if (timestamps.length >= this.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((timestamps[0] + this.windowMs - nowMs) / 1000));
      return { allowed: false, retryAfterSec, remaining: 0 };
    }
    timestamps.push(nowMs);
    return {
      allowed: true,
      retryAfterSec: 0,
      remaining: Math.max(0, this.maxRequests - timestamps.length),
    };
  }

  reset() {
    this.buckets.clear();
  }
}

module.exports = { DeviceRateLimiter };
