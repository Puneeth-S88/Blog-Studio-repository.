# Technical Requirements Document — TRD v1.4 (Phase 0 Validation Update)

- **Baseline**: TRD v1.3
- **Update Date**: 2026-12-25
- **Status**: Draft Phase 0 Evidence Update (Pending Management Review)

## Revision History
- **v1.4 (2026-12-25)**: Updated Sections 5, 12, 17, 18, 22, 23, and Appendix B with live Cloudflare Workers Free verification and local PoC-1 through PoC-9 test evidence.

## Section 5 — Trusted Backend Findings
- **Live Runtime Verified**: `blog-studio-api.unresearchanddevelopment.workers.dev` runs on **Cloudflare Workers Free ($0)** with **no payment method on file**, compatibility date `2026-12-15`, and 7d CPU P99 of `531 µs` on `/health`.
- **Retry Policy Update (Section 5.5)**: Local 50-way concurrent append testing (`worker/tests/poc1.test.js`) demonstrated that 3 retries on `audit_meta/head` are insufficient for simultaneous bursts; `maxRetries` was raised to `40` with jittered exponential backoff.
- **Remaining Validation**: Live Firebase Spark Admin REST token/Firestore calls (`TR-TB-01`..`04`) remain `NOT VALIDATED` until `FIREBASE_PROJECT_ID` and `FIREBASE_SERVICE_ACCOUNT_JSON` are bound as encrypted Worker secrets.

## Section 12 — Shared Media Findings
- **Adapter Implemented**: `packages/media-store/src/mediaStore.js` implements `createUploadTarget`, `headObject`, `createDownloadUrl`, `deleteObject`, and `listObjects` with magic-byte validation, SVG sanitization, SHA-256 checksums, 5-minute signed URLs, and safe cap-exhaustion errors.
- **Provider Status**: M8 (Firebase Storage) rejected under zero-billing; M1 (Supabase Free) and M3 (Org S3/NAS) remain pending live account provisioning.

## Section 17 — PoC Results Summary
- **Local Automated Suite**: 23/23 tests passing across PoC-1 through PoC-9 (`node --test`).
- **Live Verification**: PoC-1 `/health` and Cloudflare Free plan verified; live Firebase & external media tests remain `PARTIAL` / `PENDING`.

## Section 18 — Measured Capacity & Quotas (Baseline 25 Users/Day)
- **Cloudflare Workers Free**: 925 req/day = `0.93%` of 100,000/day limit; local p95 latency `0.097–1.016 ms` (< 8 ms target).
- **Firestore Spark (Estimated/Simulated)**: 3,750 reads/day (`7.5%` of 50k), 1,000 writes/day (`5.0%` of 20k); gzip compression >= `3:1` fits 1,000 articles + 25,000 revisions within 1 GiB.

## Section 22 & 23 — Open Decisions Required
1. **OD-04 / OD-15 (Media Store)**: Provision M1 (Supabase Free) or M3 (Org storage) for live PoC-2.
2. **Firebase Live Credentials**: Provide/authorize `FIREBASE_PROJECT_ID` and service-account secret binding for live PoC-1/3/4 verification.
