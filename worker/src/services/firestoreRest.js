import { uint8ArrayToBase64Url } from "../utils/crypto.js";

const textEncoder = new TextEncoder();

function pemToArrayBuffer(pem) {
  const b64 = pem
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s+/g, "");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Mints and caches a Google OAuth2 access token from a service account JSON.
 */
export class GoogleServiceAccountAuth {
  constructor(serviceAccountJson, { fetchFn = fetch } = {}) {
    this.sa = typeof serviceAccountJson === "string"
      ? JSON.parse(serviceAccountJson)
      : serviceAccountJson;
    this.fetchFn = fetchFn;
    this.cachedToken = null;
    this.expiresAtMs = 0;
    this.privateKey = null;
  }

  async getAccessToken(scope = "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/identitytoolkit") {
    const nowMs = Date.now();
    if (this.cachedToken && nowMs < this.expiresAtMs - 60000) {
      return this.cachedToken;
    }

    if (!this.privateKey) {
      this.privateKey = await crypto.subtle.importKey(
        "pkcs8",
        pemToArrayBuffer(this.sa.private_key),
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["sign"]
      );
    }

    const nowSec = Math.floor(nowMs / 1000);
    const header = uint8ArrayToBase64Url(textEncoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT" })));
    const payload = uint8ArrayToBase64Url(
      textEncoder.encode(
        JSON.stringify({
          iss: this.sa.client_email,
          scope,
          aud: "https://oauth2.googleapis.com/token",
          iat: nowSec,
          exp: nowSec + 3600
        })
      )
    );
    const signingInput = `${header}.${payload}`;
    const sig = await crypto.subtle.sign(
      { name: "RSASSA-PKCS1-v1_5" },
      this.privateKey,
      textEncoder.encode(signingInput)
    );
    const assertion = `${signingInput}.${uint8ArrayToBase64Url(new Uint8Array(sig))}`;

    const res = await this.fetchFn("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${assertion}`
    });
    if (!res.ok) {
      throw new Error(`Google OAuth token exchange failed (${res.status})`);
    }
    const json = await res.json();
    this.cachedToken = json.access_token;
    this.expiresAtMs = nowMs + (json.expires_in || 3600) * 1000;
    return this.cachedToken;
  }
}

export function toFirestoreValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === "boolean") return { booleanValue: val };
  if (typeof val === "number") {
    return Number.isInteger(val) ? { integerValue: String(val) } : { doubleValue: val };
  }
  if (typeof val === "string") return { stringValue: val };
  if (Array.isArray(val)) return { arrayValue: { values: val.map(toFirestoreValue) } };
  if (typeof val === "object") {
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFirestoreValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function fromFirestoreValue(v) {
  if (!v || "nullValue" in v) return null;
  if ("booleanValue" in v) return v.booleanValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("stringValue" in v) return v.stringValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(fromFirestoreValue);
  if ("mapValue" in v) {
    const out = {};
    for (const [k, val] of Object.entries(v.mapValue.fields || {})) {
      out[k] = fromFirestoreValue(val);
    }
    return out;
  }
  return null;
}

export class FirestoreRestStore {
  constructor({ projectId, auth, databaseId = "(default)", fetchFn = fetch }) {
    this.projectId = projectId;
    this.auth = auth;
    this.databaseId = databaseId;
    this.fetchFn = fetchFn;
    this.baseUrl = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/${databaseId}/documents`;
  }

  async getDocument(path) {
    const token = await this.auth.getAccessToken();
    const res = await this.fetchFn(`${this.baseUrl}/${path}`, {
      headers: { authorization: `Bearer ${token}` }
    });
    if (res.status === 404) {
      return { exists: false, data: null, updateTime: null };
    }
    if (!res.ok) {
      throw new Error(`Firestore getDocument failed (${res.status})`);
    }
    const doc = await res.json();
    return {
      exists: true,
      data: fromFirestoreValue({ mapValue: { fields: doc.fields || {} } }),
      updateTime: doc.updateTime
    };
  }

  async commit(writes) {
    const token = await this.auth.getAccessToken();
    const firestoreWrites = writes.map((w) => {
      const name = `projects/${this.projectId}/databases/${this.databaseId}/documents/${w.path}`;
      const out = w.type === "delete"
        ? { delete: name }
        : {
            update: {
              name,
              fields: toFirestoreValue(w.data).mapValue.fields
            }
          };
      if (w.precondition) {
        out.currentDocument = {};
        if (w.precondition.exists !== undefined) {
          out.currentDocument.exists = w.precondition.exists;
        }
        if (w.precondition.updateTime !== undefined) {
          out.currentDocument.updateTime = w.precondition.updateTime;
        }
      }
      return out;
    });

    const res = await this.fetchFn(
      `https://firestore.googleapis.com/v1/projects/${this.projectId}/databases/${this.databaseId}/documents:commit`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ writes: firestoreWrites })
      }
    );
    if (res.status === 409 || res.status === 400) {
      const err = new Error("Firestore commit precondition failed");
      err.status = 409;
      err.code = "ABORTED_PRECONDITION";
      throw err;
    }
    if (!res.ok) {
      throw new Error(`Firestore commit failed (${res.status})`);
    }
    return res.json();
  }
}
