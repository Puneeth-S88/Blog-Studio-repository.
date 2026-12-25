# Blog Studio — Deployment, Secret Configuration, and Rollback Plan

## 1. Secure Firebase Secret Configuration Procedure (Zero-Exposure)

**Security Rules:**
- **Never** paste service-account JSON keys, private keys, or tokens into chat, Git commits, `.env` files, or `wrangler.toml`.
- Keep the downloaded service-account JSON file outside the Git repository (or in an ignored path) and delete temporary copies after binding.

### Step-by-Step Secret Binding (Cloudflare Workers)
1. **Verify least-privilege IAM** on the Firebase service account in Google Cloud IAM:
   - Assign **`roles/datastore.user`** (Cloud Datastore User) for Firestore REST access.
   - Assign a custom role with **`firebaseauth.users.create`**, **`firebaseauth.users.get`**, **`firebaseauth.users.update`** (or `roles/firebaseauth.admin`) for Identity Toolkit REST calls.
   - Do **not** grant `roles/owner`, `roles/editor`, or `roles/firebase.admin`.
2. **Authenticate Wrangler** locally (or via Cloudflare Dashboard -> Workers & Pages -> `blog-studio-api` -> Settings -> Variables and Secrets):
   ```powershell
   npx wrangler login
   ```
3. **Bind `FIREBASE_PROJECT_ID`** (non-secret identifier, or encrypted secret):
   ```powershell
   cd worker
   npx wrangler secret put FIREBASE_PROJECT_ID
   # Enter your Firebase project ID when prompted
   ```
4. **Bind `FIREBASE_SERVICE_ACCOUNT_JSON`** directly from the local JSON file without printing it to terminal history:
   ```powershell
   Get-Content -Raw "C:\path\to\outside-repo\service-account.json" | npx wrangler secret put FIREBASE_SERVICE_ACCOUNT_JSON
   ```
   *(Alternatively, upload via Cloudflare Dashboard -> `blog-studio-api` -> Settings -> Variables and Secrets -> Add Secret.)*
5. **Verify secret binding** without printing values:
   ```powershell
   npx wrangler secret list
   ```

---

## 2. Cloudflare Worker Deployment Plan (`blog-studio-api`)

- **Target Worker**: `blog-studio-api` (`https://blog-studio-api.unresearchanddevelopment.workers.dev/`)
- **Pre-deploy checklist**:
  1. `node --test` passes 24/24 local tests.
  2. `npm run scan:secrets` returns `0` findings.
  3. `FIREBASE_PROJECT_ID` and `FIREBASE_SERVICE_ACCOUNT_JSON` secrets are bound.
- **Deploy command** (only after explicit manager approval):
  ```powershell
  cd worker
  npx wrangler deploy
  ```
- **Post-deploy verification**:
  1. `GET https://blog-studio-api.unresearchanddevelopment.workers.dev/health` returns HTTP `200` with exact payload:
     `{"service":"blog-studio-api","status":"ok","phase":"phase-0","test":"health-check"}`
  2. Unauthenticated `POST /auth/verify` returns HTTP `401` (`MISSING_TOKEN`).
  3. Authenticated `POST /auth/verify` with a valid Firebase ID token returns HTTP `200` (for an Active user in Firestore).

---

## 3. Existing Functionality Compatibility & Rollback Plan

- **Compatibility**:
  - `GET /health` is preserved verbatim (same path, status 200, and exact JSON fields).
  - Non-`/health` routes previously returned a placeholder `{ service: "blog-studio-api", status: "running" }` without auth; the new Worker intentionally fails closed with HTTP `401` unless a valid Firebase ID token is supplied (TR-TB-07).
- **Instant Rollback**:
  - Baseline working version in Cloudflare Dashboard is **`4a5799fc-75d1-48bd-9675-f5402593503b`**.
  - **CLI rollback**:
    ```powershell
    cd worker
    npx wrangler rollback 4a5799fc-75d1-48bd-9675-f5402593503b
    ```
  - **Dashboard rollback**: Workers & Pages -> `blog-studio-api` -> Deployments -> `4a5799fc` -> **Rollback to this version** (restores 100% traffic immediately).
