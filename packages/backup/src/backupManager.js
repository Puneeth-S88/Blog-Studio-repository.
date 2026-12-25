/**
 * Encrypted Backup & Chunked Restore Manager (TRD Section 15 & PoC-8).
 */

import { sha256Hex } from "../../../worker/src/utils/crypto.js";
import { deriveAesKey } from "../../offline-cache/src/cacheStore.js";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export async function createEncryptedBackup({ documents, mediaBlobs, auditHead, passphrase }) {
  const mediaEntries = [];
  for (const m of mediaBlobs) {
    mediaEntries.push({
      key: m.key,
      sha256: await sha256Hex(m.bytes),
      size: m.bytes.length,
      b64: Buffer.from(m.bytes).toString("base64")
    });
  }

  const payload = {
    manifest: {
      version: "1.0",
      createdAt: new Date().toISOString(),
      documentCount: documents.length,
      mediaCount: mediaEntries.length,
      auditHead
    },
    documents,
    media: mediaEntries
  };

  const plainBytes = textEncoder.encode(JSON.stringify(payload));
  const payloadSha256 = await sha256Hex(plainBytes);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(passphrase, salt);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plainBytes)
  );

  return {
    salt: Buffer.from(salt).toString("base64"),
    iv: Buffer.from(iv).toString("base64"),
    payloadSha256,
    ciphertext: Buffer.from(ciphertext).toString("base64")
  };
}

export async function restoreEncryptedBackup(pkg, { passphrase, chunkSize = 100, targetStore, targetMedia }) {
  const salt = new Uint8Array(Buffer.from(pkg.salt, "base64"));
  const iv = new Uint8Array(Buffer.from(pkg.iv, "base64"));
  const ct = new Uint8Array(Buffer.from(pkg.ciphertext, "base64"));
  const key = await deriveAesKey(passphrase, salt);

  let plainBuf;
  try {
    plainBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  } catch {
    throw new Error("BACKUP_DECRYPT_FAILED");
  }

  const plainBytes = new Uint8Array(plainBuf);
  if ((await sha256Hex(plainBytes)) !== pkg.payloadSha256) {
    throw new Error("BACKUP_CHECKSUM_MISMATCH");
  }

  const data = JSON.parse(textDecoder.decode(plainBytes));
  if (data.documents.length !== data.manifest.documentCount) {
    throw new Error("DOCUMENT_COUNT_MISMATCH");
  }

  // Verify all media checksums before restore
  for (const m of data.media) {
    const bytes = new Uint8Array(Buffer.from(m.b64, "base64"));
    if ((await sha256Hex(bytes)) !== m.sha256) {
      throw new Error(`MEDIA_CHECKSUM_MISMATCH:${m.key}`);
    }
    targetMedia.set(m.key, bytes);
  }

  // Chunked restore
  let restoredDocs = 0;
  for (let i = 0; i < data.documents.length; i += chunkSize) {
    const chunk = data.documents.slice(i, i + chunkSize);
    for (const d of chunk) {
      targetStore.set(d.id, d);
      restoredDocs += 1;
    }
  }

  return {
    restoredDocs,
    restoredMedia: data.media.length,
    auditHead: data.manifest.auditHead
  };
}
