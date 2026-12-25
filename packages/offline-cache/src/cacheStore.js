/**
 * Encrypted Offline CacheStore (AES-GCM 256) + Sync Queue + Revocation Purge (PoC-5).
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export async function deriveAesKey(passphrase, saltBytes) {
  const baseKey = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(passphrase),
    "PBKDF2",
    false,
    ["deriveKey"]
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: saltBytes, iterations: 10000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"]
  );
}

export class EncryptedCacheStore {
  constructor({ uid, ttlMs = 24 * 3600 * 1000, nowMs = () => Date.now(), backingMap = new Map() }) {
    this.uid = uid;
    this.ttlMs = ttlMs;
    this.nowMs = nowMs;
    this.backingMap = backingMap;
    this.salt = crypto.getRandomValues(new Uint8Array(16));
    this.key = null;
    this.createdAtMs = this.nowMs();
    this.pendingQueue = [];
    this.revoked = false;
  }

  async init(secret) {
    this.key = await deriveAesKey(`${this.uid}:${secret}`, this.salt);
  }

  _checkOpen() {
    if (this.revoked) throw new Error("CACHE_REVOKED");
    if (this.nowMs() - this.createdAtMs > this.ttlMs) {
      throw new Error("CACHE_TTL_EXPIRED");
    }
    if (!this.key) throw new Error("CACHE_NOT_INITIALIZED");
  }

  async put(recordKey, payloadObj) {
    this._checkOpen();
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plaintext = textEncoder.encode(JSON.stringify(payloadObj));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.key, plaintext);
    this.backingMap.set(`${this.uid}:${recordKey}`, {
      iv: Array.from(iv),
      ct: Array.from(new Uint8Array(ciphertext)),
      updatedAtMs: this.nowMs()
    });
  }

  async get(recordKey) {
    this._checkOpen();
    const entry = this.backingMap.get(`${this.uid}:${recordKey}`);
    if (!entry) return null;
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: new Uint8Array(entry.iv) },
      this.key,
      new Uint8Array(entry.ct)
    );
    return JSON.parse(textDecoder.decode(plainBuf));
  }

  queuePendingWrite(op) {
    this._checkOpen();
    this.pendingQueue.push(op);
  }

  async syncWithServer(serverStore, { isUserRevoked = false } = {}) {
    if (isUserRevoked || this.revoked) {
      await this.purge();
      return { synced: 0, conflicts: 0, abortedDueToRevocation: true };
    }
    let synced = 0;
    const conflicts = [];
    const remaining = [];
    for (const op of this.pendingQueue) {
      const remote = serverStore.get(op.docId);
      if (remote && remote.version !== op.baseVersion) {
        conflicts.push({ docId: op.docId, local: op.data, remote: remote.data });
        remaining.push(op);
      } else {
        serverStore.set(op.docId, {
          version: (remote?.version || 0) + 1,
          data: op.data
        });
        synced += 1;
      }
    }
    this.pendingQueue = remaining;
    return { synced, conflicts: conflicts.length, conflictDetails: conflicts, abortedDueToRevocation: false };
  }

  async purge() {
    this.revoked = true;
    this.pendingQueue = [];
    for (const k of [...this.backingMap.keys()]) {
      if (k.startsWith(`${this.uid}:`)) {
        this.backingMap.delete(k);
      }
    }
    this.key = null;
  }
}
