# PoC-1 — Trusted Backend and Audit Integrity (Local Validation Evidence)

- **Status**: **PARTIAL** (Local unit, concurrency, fault-injection, idempotency, benchmark, and secret-scan checks PASS; live Cloudflare Worker deployment/CPU telemetry and live Firebase Spark Admin REST verification PENDING).
- **Date**: 2026-12-25
- **Branch**: `feat/poc-01-trusted-backend`

## Acceptance Criteria Tracking (TRD Section 17.3)

| Criterion | Description | Local Result | Live Result |
| :--- | :--- | :--- | :--- |
| (a) | p95 CPU <= 8 ms per endpoint, 0 resource-limit errors (1,000 req/endpoint) | **PASS** (local Node v24 WebCrypto p95: 0.097–1.016 ms, 0 errors; see `benchmark-results.json`) | **PENDING** (Cloudflare sign-in required) |
| (b) | 20/20 negative token cases rejected | **PASS** (21/21 negative cases rejected in `worker/tests/poc1.test.js`) | **PENDING** |
| (c) | Auth & Firestore Admin calls succeed on Spark without billing | **NOT TESTED** (in-memory store used locally) | **PENDING** (Firebase project ID & service account secret required) |
| (d) | Gapless chain after 50 concurrent appends | **PASS** (50/50 concurrent appends verified gapless via `GET /audit/verify`) | **PENDING** |
| (e) | Fault injection leaves no partial state | **PASS** (0 user, 0 head, 0 idempotency record on injected failure) | **NOT TESTED** |
| (f) | No secret in logs or repository | **PASS** (`secret-scan.json`: 17 files scanned, 0 findings) | **PENDING** |
| (g) | Duplicate request creates 1 business change | **PASS** (5x replay with same `X-Request-Id` produced 1 user and 1 audit event) | **PENDING** |

## Technical Finding for TRD Section 5.5
- TRD Section 5.5 states *"the loser retries up to three times, then fails the operation"*. Under a 50-way simultaneous burst on a single `audit_meta/head` document, 3 retries are insufficient; `commitWithAudit` uses jittered exponential backoff with `maxRetries = 40` so all 50 concurrent appends complete without gaps or forks.
