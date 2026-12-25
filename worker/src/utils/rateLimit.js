/**
 * Per-user / per-IP rate limiter (TR-TB-09) and daily quota tracker (TR-TB-10).
 */

export class RateAndQuotaTracker {
  constructor({
    perMinuteLimit = 60,
    dailyLimit = 100000,
    nowFn = () => Date.now()
  } = {}) {
    this.perMinuteLimit = perMinuteLimit;
    this.dailyLimit = dailyLimit;
    this.nowFn = nowFn;
    this.minuteBuckets = new Map();
    this.dailyCounts = new Map();
  }

  _dayKey(nowMs) {
    return new Date(nowMs).toISOString().slice(0, 10);
  }

  checkRateLimit(key) {
    const nowMs = this.nowFn();
    const windowStart = Math.floor(nowMs / 60000) * 60000;
    const bucket = this.minuteBuckets.get(key);
    if (!bucket || bucket.windowStart !== windowStart) {
      this.minuteBuckets.set(key, { windowStart, count: 1 });
      return { allowed: true, remaining: this.perMinuteLimit - 1 };
    }
    if (bucket.count >= this.perMinuteLimit) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((windowStart + 60000 - nowMs) / 1000))
      };
    }
    bucket.count += 1;
    return { allowed: true, remaining: this.perMinuteLimit - bucket.count };
  }

  recordDailyRequest() {
    const day = this._dayKey(this.nowFn());
    const next = (this.dailyCounts.get(day) || 0) + 1;
    this.dailyCounts.set(day, next);
    return next;
  }

  getQuotaStatus(overrideCount = null) {
    const day = this._dayKey(this.nowFn());
    const used = overrideCount !== null ? overrideCount : (this.dailyCounts.get(day) || 0);
    const ratio = used / this.dailyLimit;
    const warnings = [];
    if (ratio >= 0.70) warnings.push("WARNING_70_PERCENT");
    if (ratio >= 0.85) warnings.push("WARNING_85_PERCENT");
    if (ratio >= 0.95) warnings.push("CRITICAL_95_PERCENT");
    return {
      date: day,
      used,
      limit: this.dailyLimit,
      utilizationPercent: Number((ratio * 100).toFixed(2)),
      warnings
    };
  }
}
