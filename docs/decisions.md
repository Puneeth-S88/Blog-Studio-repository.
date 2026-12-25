# Blog Studio — Phase 0 Manager Decision Document

**Date**: 2026-12-25  
**Branch**: `feat/poc-01-trusted-backend`  
**Status**: Pending Management Approval

---

## Decision 1: Firebase Credentials & Least-Privilege IAM (Unblocks PoC-1c, PoC-3, PoC-4 Live)

- **Requirement**: Live validation of Firebase Spark Admin REST calls (`FirestoreRestStore` + `FirebaseAuthRestAdapter`) from `blog-studio-api`.
- **Required Permissions**:
  - `roles/datastore.user` (Firestore document read/write)
  - `firebaseauth.users.create`, `firebaseauth.users.get`, `firebaseauth.users.update` (custom role or `roles/firebaseauth.admin`)
- **Action Requested**: Authorize binding `FIREBASE_PROJECT_ID` and `FIREBASE_SERVICE_ACCOUNT_JSON` as encrypted Cloudflare Worker secrets per [deployment.md](deployment.md) and deploying `feat/poc-01-trusted-backend` to `blog-studio-api`.

---

## Decision 2: PoC-2 & PoC-8 Zero-Billing Shared Media Storage (OD-04 / OD-15)

| Option | Zero-Billing Status | Free Quota | Limitations & Risks | Data Portability |
| :--- | :--- | :--- | :--- | :--- |
| **M1: Supabase Storage Free** | **PASS ($0, no card)** | 1 GB storage, 5 GB egress/mo | Pauses after 7 days of inactivity; 1 GB is tight vs. ~0.72 GB Year-1 estimate and 700 MB PoC-8 target. | High (S3-compatible API; exportable via `listObjects`). |
| **M2: Cloudflare R2** | **CONDITIONAL** | 10 GB-mo storage, 1M Class A, 10M Class B, 0 egress | May require payment method on file; overages are billable (conflicts with strict zero-billing). | High (S3 API + native Worker integration). |
| **M3: Org-Managed S3/HTTPS** | **PASS ($0 vendor)** | Organization-defined | Requires internal IT server/NAS, HTTPS endpoint, uptime, and patching. | Highest (full internal ownership). |
| **M8: Firebase Cloud Storage** | **BLOCKED BY BILLING** | N/A on Spark | Requires Blaze pay-as-you-go plan (Spark returns 402/403). | N/A under zero-billing. |

- **Recommendation**: Approve **M1 (Supabase Storage Free)** for immediate zero-billing PoC-2 validation (or **M3** if an organization HTTPS/S3 endpoint is available). Note that under M1's 1 GB cap, PoC-8's 700 MB media backup test will consume ~70% of total free storage and must be cleaned up immediately after verification.

---

## Decision 3: GitHub Repository Visibility (`Puneeth-S88/Blog-Studio-repository.`)

- **Current State**: **Public** (`ADMIN` access).
- **Security Implications**: Anyone on the internet can read source code, Worker endpoints, Firestore security rules, schema, and Phase 0 reports. While `npm run scan:secrets` confirms **0** secrets are committed, public visibility exposes internal architecture and increases reconnaissance risk.
- **Action Requested**: Confirm whether to keep the repository **Public** or switch it to **Private** before adding production project identifiers or operational runbooks.
