import test from "node:test";
import assert from "node:assert/strict";
import { LocalSimulatedMediaStore } from "../../packages/media-store/src/mediaStore.js";
import { sha256Hex } from "../../worker/src/utils/crypto.js";

function makePngBytes(size = 256, fill = 0x41) {
  const b = new Uint8Array(size);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d], 0);
  for (let i = 12; i < size; i += 1) b[i] = fill;
  return b;
}

test("PoC-2: 30-file upload, cross-device download, and security controls", async () => {
  let now = 1_700_000_000_000;
  const store = new LocalSimulatedMediaStore({
    maxStorageBytes: 1024 * 1024, // 1 MiB cap for cap-exhaustion test
    maxFileBytes: 50 * 1024,
    nowMs: () => now
  });

  // Device 1: User A uploads 30 valid PNG files
  const keys = [];
  for (let i = 0; i < 30; i += 1) {
    const bytes = makePngBytes(256, i + 1);
    const sha = await sha256Hex(bytes);
    const key = `proj-a/img-${i + 1}.png`;
    const ticket = await store.createUploadTarget({
      key,
      size: bytes.length,
      mimeType: "image/png",
      expectedSha256: sha,
      projectId: "proj-a",
      uploaderUid: "user-a"
    });
    const res = await store.uploadWithTicket(ticket.ticketId, bytes);
    assert.equal(res.sha256, sha);
    keys.push(key);
  }
  assert.equal((await store.listObjects("proj-a/")).length, 30);

  // Device 2: User B (empty browser storage) downloads via signed URL
  const url = await store.createDownloadUrl(keys[0], { ttlSec: 300, requesterActive: true, isProjectMember: true });
  const downloaded = await store.downloadFromSignedUrl(url);
  assert.equal(downloaded.length, 256);

  // Non-member, removed member, and suspended user denied
  await assert.rejects(
    () => store.createDownloadUrl(keys[0], { requesterActive: true, isProjectMember: false }),
    { code: "ACCESS_DENIED" }
  );
  await assert.rejects(
    () => store.createDownloadUrl(keys[0], { requesterActive: false, isProjectMember: true }),
    { code: "ACCESS_DENIED" }
  );

  // Signed URL expiry within 5 minutes (+30s tolerance)
  now += 305_000;
  await assert.rejects(() => store.downloadFromSignedUrl(url), { code: "URL_EXPIRED" });

  // Wrong signature (EXE/text disguised as PNG)
  const fakePng = new TextEncoder().encode("MZ-not-a-png-file-at-all");
  const badSigTicket = await store.createUploadTarget({
    key: "proj-a/bad.png",
    size: fakePng.length,
    mimeType: "image/png",
    expectedSha256: await sha256Hex(fakePng),
    projectId: "proj-a",
    uploaderUid: "user-a"
  });
  await assert.rejects(() => store.uploadWithTicket(badSigTicket.ticketId, fakePng), { code: "SIGNATURE_MISMATCH" });

  // Oversize rejection
  await assert.rejects(
    () => store.createUploadTarget({
      key: "proj-a/huge.png",
      size: 60 * 1024,
      mimeType: "image/png",
      expectedSha256: "00",
      projectId: "proj-a",
      uploaderUid: "user-a"
    }),
    { code: "FILE_TOO_LARGE" }
  );

  // SVG script & event-handler sanitization
  const dirtySvg = new TextEncoder().encode('<svg onload="alert(1)"><script>evil()</script><circle r="5"/></svg>');
  const svgTicket = await store.createUploadTarget({
    key: "proj-a/icon.svg",
    size: dirtySvg.length,
    mimeType: "image/svg+xml",
    expectedSha256: null,
    projectId: "proj-a",
    uploaderUid: "user-a"
  });
  await store.uploadWithTicket(svgTicket.ticketId, dirtySvg);
  const svgUrl = await store.createDownloadUrl("proj-a/icon.svg");
  const cleanSvgText = new TextDecoder().decode(await store.downloadFromSignedUrl(svgUrl));
  assert.equal(cleanSvgText.includes("<script"), false);
  assert.equal(cleanSvgText.includes("onload"), false);

  // Interrupted upload & hash mismatch
  const validBytes = makePngBytes(128, 9);
  const tInt = await store.createUploadTarget({
    key: "proj-a/int.png",
    size: validBytes.length,
    mimeType: "image/png",
    expectedSha256: await sha256Hex(validBytes),
    projectId: "proj-a",
    uploaderUid: "user-a"
  });
  await assert.rejects(() => store.uploadWithTicket(tInt.ticketId, validBytes, { interrupted: true }), {
    code: "UPLOAD_INTERRUPTED"
  });

  const tHash = await store.createUploadTarget({
    key: "proj-a/hashbad.png",
    size: validBytes.length,
    mimeType: "image/png",
    expectedSha256: "f".repeat(64),
    projectId: "proj-a",
    uploaderUid: "user-a"
  });
  await assert.rejects(() => store.uploadWithTicket(tHash.ticketId, validBytes), { code: "HASH_MISMATCH" });

  // Referenced vs unreferenced deletion
  store.objects.get(keys[0]).references = 1;
  await assert.rejects(() => store.deleteObject(keys[0]), { code: "ASSET_REFERENCED" });
  const delRes = await store.deleteObject(keys[1]);
  assert.equal(delRes.deleted, true);

  // Free cap fails safely without overage
  const capFill = makePngBytes(40 * 1024, 3);
  let capHit = false;
  for (let i = 0; i < 40; i += 1) {
    try {
      const t = await store.createUploadTarget({
        key: `proj-a/cap-${i}.png`,
        size: capFill.length,
        mimeType: "image/png",
        expectedSha256: await sha256Hex(capFill),
        projectId: "proj-a",
        uploaderUid: "user-a"
      });
      await store.uploadWithTicket(t.ticketId, capFill);
    } catch (err) {
      if (err.code === "STORAGE_CAP_EXCEEDED") {
        capHit = true;
        break;
      }
      throw err;
    }
  }
  assert.equal(capHit, true);
});
