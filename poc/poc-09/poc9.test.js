import test from "node:test";
import assert from "node:assert/strict";
import { RateAndQuotaTracker } from "../../worker/src/utils/rateLimit.js";

/**
 * PoC-9: Cost & Quota Validation (25-user 1-day baseline simulation against Spark & Workers Free).
 */

test("PoC-9: 25-user baseline stays <= 80% of Spark and Workers Free limits", () => {
  const SPARK_DAILY_READS = 50000;
  const SPARK_DAILY_WRITES = 20000;
  const WORKERS_DAILY_REQUESTS = 100000;

  // 25 active users/day: ~150 reads/user, ~40 writes/user, ~37 Worker requests/user
  const users = 25;
  const dailyReads = users * 150; // 3,750 (7.5%)
  const dailyWrites = users * 40; // 1,000 (5.0%)
  const dailyWorkerReqs = users * 37; // 925 (0.925%)

  assert.ok(dailyReads / SPARK_DAILY_READS <= 0.80);
  assert.ok(dailyWrites / SPARK_DAILY_WRITES <= 0.80);
  assert.ok(dailyWorkerReqs / WORKERS_DAILY_REQUESTS <= 0.80);

  // Quota warning thresholds at 70%, 85%, 95%
  const tracker = new RateAndQuotaTracker({ dailyLimit: WORKERS_DAILY_REQUESTS });
  assert.deepEqual(tracker.getQuotaStatus(70000).warnings, ["WARNING_70_PERCENT"]);
  assert.deepEqual(tracker.getQuotaStatus(85000).warnings, ["WARNING_70_PERCENT", "WARNING_85_PERCENT"]);
  assert.deepEqual(tracker.getQuotaStatus(95000).warnings, [
    "WARNING_70_PERCENT",
    "WARNING_85_PERCENT",
    "CRITICAL_95_PERCENT"
  ]);
});
