/**
 * Isolated Firebase Auth Identity Toolkit REST Adapter (PoC-1 / PoC-3).
 * Uses GoogleServiceAccountAuth OAuth2 token; never logs keys or tokens.
 * Live execution requires FIREBASE_PROJECT_ID and FIREBASE_SERVICE_ACCOUNT_JSON.
 */

export class FirebaseAuthRestAdapter {
  constructor({ projectId, auth, fetchFn = fetch }) {
    this.projectId = projectId;
    this.auth = auth;
    this.fetchFn = fetchFn;
    this.baseUrl = `https://identitytoolkit.googleapis.com/v1/projects/${projectId}`;
  }

  async _post(endpoint, body) {
    const token = await this.auth.getAccessToken(
      "https://www.googleapis.com/auth/identitytoolkit"
    );
    const res = await this.fetchFn(`${this.baseUrl}/${endpoint}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json"
      },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      throw new Error(`Firebase Auth REST ${endpoint} failed (${res.status})`);
    }
    return res.json();
  }

  async createUser({ uid, email, displayName }) {
    return this._post("accounts", {
      localId: uid,
      email,
      displayName: displayName || undefined,
      emailVerified: false
    });
  }

  async setUserDisabled({ uid, disabled }) {
    const payload = { localId: uid, disableUser: Boolean(disabled) };
    if (disabled) {
      payload.validSince = String(Math.floor(Date.now() / 1000));
    }
    return this._post("accounts:update", payload);
  }
}
