import test from "node:test";
import assert from "node:assert/strict";
import { createEncryptedBackup, restoreEncryptedBackup } from "../../packages/backup/src/backupManager.js";

test("PoC-8: Encrypted backup & chunked restore (5,000 docs + media binaries)", async () => {
  const documents = Array.from({ length: 5000 }, (_, i) => ({
    id: `doc-${i}`,
    projectId: i < 2500 ? "proj-a" : "proj-b",
    title: `Article ${i}`
  }));
  // Synthetic media subset (10 MB) — 700 MB full-scale media test requires live M1/M3 free store
  const mediaBlobs = Array.from({ length: 10 }, (_, i) => ({
    key: `proj-a/asset-${i}.bin`,
    bytes: new Uint8Array(1024 * 1024).fill(i + 1)
  }));

  const pkg = await createEncryptedBackup({
    documents,
    mediaBlobs,
    auditHead: { sequence: 50, hash: "a".repeat(64) },
    passphrase: "strong-backup-passphrase"
  });

  // Wrong passphrase rejected
  await assert.rejects(
    () => restoreEncryptedBackup(pkg, {
      passphrase: "wrong-passphrase",
      targetStore: new Map(),
      targetMedia: new Map()
    }),
    { message: "BACKUP_DECRYPT_FAILED" }
  );

  // Tampered ciphertext rejected
  const tampered = { ...pkg, ciphertext: "AAAA" + pkg.ciphertext.slice(4) };
  await assert.rejects(
    () => restoreEncryptedBackup(tampered, {
      passphrase: "strong-backup-passphrase",
      targetStore: new Map(),
      targetMedia: new Map()
    }),
    { message: "BACKUP_DECRYPT_FAILED" }
  );

  // Valid chunked restore
  const targetStore = new Map();
  const targetMedia = new Map();
  const res = await restoreEncryptedBackup(pkg, {
    passphrase: "strong-backup-passphrase",
    chunkSize: 500,
    targetStore,
    targetMedia
  });
  assert.equal(res.restoredDocs, 5000);
  assert.equal(res.restoredMedia, 10);
  assert.equal(targetStore.size, 5000);
  assert.equal(targetMedia.size, 10);
});
