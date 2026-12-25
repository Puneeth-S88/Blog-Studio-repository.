# Technical Requirements Document — TRD v1.4 (Phase 0 Validation Update)

- **Baseline**: TRD v1.3
- **Update Date**: 2026-12-25
- **Status**: Draft Phase 0 Evidence Update (Pending Management Review)

## Revision History
- **v1.4 (2026-12-25)**: Updated Sections 5, 10, 12, 17, 18, 22, 23 with live Cloudflare Workers Free verification, Firestore Emulator rules validation, schema alignment, PoC-6 PARTIAL reclassification, and local PoC-1 through PoC-9 test evidence.

## Section 5 — Trusted Backend Findings
- **Live Runtime Verified**: `blog-studio-api.unresearchanddevelopment.workers.dev` runs on **Cloudflare Workers Free ($0)** with **no payment method on file**, compatibility date `2026-12-15`, and 7d CPU P99 of `531 µs` on `/health`.
- **Auth & Firestore Alignment**: `worker/src/` aligns with TRD Section 6.2 (`organizationRole`, `accountStatus`, `projectRole`, `perms`, `auditLogs`, `auditHead/main`). Firebase Auth Identity Toolkit REST operations are isolated in `worker/src/services/firebaseAuthRest.js` (`NOT TESTED LIVE` until credentials are authorized).
- **Retry Policy Update (Section 5.5)**: 50-way concurrent append testing showed 3 retries on `auditHead/main` are insufficient under simultaneous bursts; `maxRetries` is set to `40` with jittered exponential backoff.

## Section 10 — Editor & Round-Trip Findings (PoC-6)
- **Status**: **PARTIAL**. Canonical JSON schema, HTML/Markdown converters, allow-list sanitizer (50 hostile payloads neutralized), and 40-doc golden corpus round-trip (`p95 <= 50 ms`) pass locally. Tiptap OSS vs. an alternative browser editor and WCAG 2.2 AA UI dialog/toolbar verification remain `NOT TESTED`.

## Section 12 — Shared Media Findings (PoC-2)
- **Adapter Implemented**: `packages/media-store/src/mediaStore.js` passes local security, 5-minute signed URL expiry, SVG sanitization, and cap-guard tests.
- **Provider Status**: M8 (Firebase Storage) blocked by billing; M1 (Supabase Free) and M3 (Org S3/NAS) pending live provisioning decision.

## Section 17 — PoC Results Summary
- **Local Automated Suite**: **24/24** tests passing across PoC-1 through PoC-9 (`node --test`).
- **Emulator Suite**: **1/1** Firestore Emulator rules test passing (`cloud-firestore-emulator-v1.23.0.jar`).
- **Live Verification**: Cloudflare `/health` and Free plan ($0) verified; live Firebase & external media tests remain `PENDING`.

## Section 18 — Measured Capacity & Quotas (Baseline 25 Users/Day)
- **Cloudflare Workers Free**: 925 req/day = `0.93%` of 100,000/day limit; local p95 latency `0.097–1.016 ms`.
- **Firestore Spark (Estimated/Simulated)**: 3,750 reads/day (`7.5%` of 50k), 1,000 writes/day (`5.0%` of 20k); gzip compression >= `3:1` fits 1,000 articles + 25,000 revisions within 1 GiB.

## Section 22 & 23 — Open Decisions Required
1. **OD-04 / OD-15 (Media Store)**: Provision M1 (Supabase Free) or M3 (Org storage) for live PoC-2.
2. **Firebase Live Credentials**: Authorize `FIREBASE_PROJECT_ID` and least-privilege `FIREBASE_SERVICE_ACCOUNT_JSON` secret binding.
3. **GitHub Visibility**: Confirm whether `Blog-Studio-repository.` should remain Public or be changed to Private.
