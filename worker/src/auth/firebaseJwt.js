import { base64UrlToUint8Array, decodeBase64UrlJson } from "../utils/crypto.js";

const GOOGLE_JWKS_URL =
  "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";

const textEncoder = new TextEncoder();

export class TokenVerificationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "TokenVerificationError";
    this.code = code;
    this.status = 401;
  }
}

/**
 * Fetches and caches Google public JWKs for Firebase ID tokens.
 */
export class JwksProvider {
  constructor({ fetchFn = fetch, jwksUrl = GOOGLE_JWKS_URL } = {}) {
    this.fetchFn = fetchFn;
    this.jwksUrl = jwksUrl;
    this.cachedKeys = null;
    this.expiresAtMs = 0;
  }

  async getKey(kid) {
    const now = Date.now();
    if (this.cachedKeys && now < this.expiresAtMs && this.cachedKeys.has(kid)) {
      return this.cachedKeys.get(kid);
    }

    const res = await this.fetchFn(this.jwksUrl);
    if (!res.ok) {
      throw new TokenVerificationError("JWKS_FETCH_FAILED", "Unable to fetch signing keys");
    }

    const cacheControl = res.headers?.get?.("cache-control") || "";
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
    const maxAgeSec = maxAgeMatch ? Number(maxAgeMatch[1]) : 300;
    const body = await res.json();
    const keyMap = new Map();
    for (const jwk of body.keys || []) {
      if (jwk.kid && jwk.kty === "RSA") {
        const cryptoKey = await crypto.subtle.importKey(
          "jwk",
          jwk,
          { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
          false,
          ["verify"]
        );
        keyMap.set(jwk.kid, cryptoKey);
      }
    }
    this.cachedKeys = keyMap;
    this.expiresAtMs = now + maxAgeSec * 1000;

    if (!keyMap.has(kid)) {
      throw new TokenVerificationError("UNKNOWN_KID", "Unknown token signing key");
    }
    return keyMap.get(kid);
  }
}

/**
 * Verifies a Firebase ID token against RS256 signature and required claims.
 */
export async function verifyFirebaseIdToken(
  token,
  {
    projectId,
    jwksProvider,
    nowSec = () => Math.floor(Date.now() / 1000),
    clockSkewSec = 60
  }
) {
  if (!projectId || typeof projectId !== "string") {
    throw new Error("FIREBASE_PROJECT_ID is not configured");
  }
  if (!token || typeof token !== "string") {
    throw new TokenVerificationError("MISSING_TOKEN", "Missing bearer token");
  }

  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !p)) {
    throw new TokenVerificationError("MALFORMED_TOKEN", "Malformed JWT structure");
  }

  let header;
  let payload;
  try {
    header = decodeBase64UrlJson(parts[0]);
    payload = decodeBase64UrlJson(parts[1]);
  } catch {
    throw new TokenVerificationError("INVALID_ENCODING", "Invalid JWT encoding");
  }

  if (!header || typeof header !== "object" || header.alg !== "RS256") {
    throw new TokenVerificationError("INVALID_ALG", "Unsupported JWT algorithm");
  }
  if (!header.kid || typeof header.kid !== "string") {
    throw new TokenVerificationError("MISSING_KID", "Missing JWT key identifier");
  }

  if (!payload || typeof payload !== "object") {
    throw new TokenVerificationError("INVALID_PAYLOAD", "Invalid JWT payload");
  }

  const currentSec = typeof nowSec === "function" ? nowSec() : nowSec;
  const expectedIssuer = `https://securetoken.google.com/${projectId}`;

  if (payload.iss !== expectedIssuer) {
    throw new TokenVerificationError("INVALID_ISSUER", "Invalid token issuer");
  }
  if (payload.aud !== projectId) {
    throw new TokenVerificationError("INVALID_AUDIENCE", "Invalid token audience");
  }
  if (typeof payload.exp !== "number" || !Number.isFinite(payload.exp)) {
    throw new TokenVerificationError("MISSING_EXP", "Missing token expiration");
  }
  if (payload.exp <= currentSec) {
    throw new TokenVerificationError("TOKEN_EXPIRED", "Token has expired");
  }
  if (typeof payload.iat !== "number" || !Number.isFinite(payload.iat)) {
    throw new TokenVerificationError("MISSING_IAT", "Missing token issued-at time");
  }
  if (payload.iat > currentSec + clockSkewSec) {
    throw new TokenVerificationError("FUTURE_IAT", "Token issued-at time is in the future");
  }
  if (payload.iat >= payload.exp) {
    throw new TokenVerificationError("INVALID_TIME_RANGE", "Token iat must precede exp");
  }
  if (
    payload.auth_time !== undefined &&
    (typeof payload.auth_time !== "number" || payload.auth_time > currentSec + clockSkewSec)
  ) {
    throw new TokenVerificationError("INVALID_AUTH_TIME", "Invalid auth_time claim");
  }
  if (typeof payload.sub !== "string" || payload.sub.length === 0 || payload.sub.length > 128) {
    throw new TokenVerificationError("INVALID_SUBJECT", "Invalid token subject");
  }

  const key = await jwksProvider.getKey(header.kid);
  const signingInput = textEncoder.encode(`${parts[0]}.${parts[1]}`);
  let signatureBytes;
  try {
    signatureBytes = base64UrlToUint8Array(parts[2]);
  } catch {
    throw new TokenVerificationError("INVALID_SIGNATURE_ENCODING", "Invalid signature encoding");
  }

  const verified = await crypto.subtle.verify(
    { name: "RSASSA-PKCS1-v1_5" },
    key,
    signatureBytes,
    signingInput
  );
  if (!verified) {
    throw new TokenVerificationError("INVALID_SIGNATURE", "JWT signature verification failed");
  }

  return {
    uid: payload.sub,
    email: payload.email || null,
    emailVerified: Boolean(payload.email_verified),
    iat: payload.iat,
    exp: payload.exp
  };
}
