import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { EncryptedCacheStore } from "../../packages/offline-cache/src/cacheStore.js";

test("PoC-5: AES-GCM encryption leaves zero plaintext in backing store", async () => {
  const backing = new Map();
  const cache = new EncryptedCacheStore({ uid: "u-1", backingMap: backing });
  await cache.init("session-secret-1");

  const secretBody = "CONFIDENTIAL_DRAFT_ARTICLE_CONTENT_XYZ";
  await cache.put("article-1", { title: "Secret Title", body: secretBody });

  // Inspect raw backing store for any plaintext leakage
  const serialized = JSON.stringify([...backing.entries()]);
  assert.equal(serialized.includes(secretBody), false);
  assert.equal(serialized.includes("Secret Title"), false);

  const decrypted = await cache.get("article-1");
  assert.equal(decrypted.body, secretBody);
});

test("PoC-5: 50 offline-sync cycles (0 lost edits) and 20 conflict trials (0 silent overwrites)", async () => {
  const server = new Map();
  const cache = new EncryptedCacheStore({ uid: "u-1" });
  await cache.init("session-secret-1");

  for (let i = 0; i < 50; i += 1) {
    const docId = `doc-${i}`;
    cache.queuePendingWrite({ docId, baseVersion: 0, data: { text: `edit-${i}` } });
    const res = await cache.syncWithServer(server);
    assert.equal(res.synced, 1);
    assert.equal(server.get(docId).data.text, `edit-${i}`);
  }

  // 20 conflict trials
  for (let i = 0; i < 20; i += 1) {
    const docId = `conflict-${i}`;
    server.set(docId, { version: 2, data: { text: "server-newer" } });
    cache.queuePendingWrite({ docId, baseVersion: 1, data: { text: "stale-offline" } });
    const res = await cache.syncWithServer(server);
    assert.equal(res.conflicts, 1);
    assert.equal(server.get(docId).data.text, "server-newer");
    cache.pendingQueue = [];
  }
});

test("PoC-5: 20 revocation-purge trials (< 30s), TTL expiry, and shared-device isolation", async () => {
  let now = 1_700_000_000_000;
  const sharedBacking = new Map();

  for (let i = 0; i < 20; i += 1) {
    const c = new EncryptedCacheStore({ uid: `rev-${i}`, backingMap: sharedBacking, nowMs: () => now });
    await c.init("sec");
    await c.put("draft", { text: "queued" });
    c.queuePendingWrite({ docId: `d-${i}`, baseVersion: 0, data: { text: "should-not-upload" } });

    const server = new Map();
    const t0 = performance.now();
    const res = await c.syncWithServer(server, { isUserRevoked: true });
    const elapsedMs = performance.now() - t0;

    assert.equal(res.abortedDueToRevocation, true);
    assert.equal(res.synced, 0);
    assert.equal(server.size, 0);
    assert.ok(elapsedMs < 30_000);
  }

  // TTL expiry refuses to open
  const ttlCache = new EncryptedCacheStore({ uid: "u-ttl", ttlMs: 60_000, nowMs: () => now });
  await ttlCache.init("sec");
  await ttlCache.put("k", { a: 1 });
  now += 61_000;
  await assert.rejects(() => ttlCache.get("k"), { message: "CACHE_TTL_EXPIRED" });

  // Second user on same browser cannot read first user's cache
  const u1 = new EncryptedCacheStore({ uid: "u-a", backingMap: sharedBacking, nowMs: () => now });
  const u2 = new EncryptedCacheStore({ uid: "u-b", backingMap: sharedBacking, nowMs: () => now });
  await u1.init("sec-a");
  await u2.init("sec-b");
  await u1.put("shared-key", { secret: "A-only" });
  assert.equal(await u2.get("shared-key"), null);
});
