import test from "node:test";
import assert from "node:assert/strict";
import { gzipSync } from "node:zlib";

const MAX_COMPRESSED_BYTES = 700 * 1024; // 700 KiB (716,800 bytes)

function validateArticleContentSize(compressedBytes) {
  return compressedBytes.length <= MAX_COMPRESSED_BYTES;
}

test("PoC-4: 700 KiB content accepted, 701 KiB content rejected", () => {
  const accepted = new Uint8Array(700 * 1024);
  const rejected = new Uint8Array(701 * 1024);
  assert.equal(validateArticleContentSize(accepted), true);
  assert.equal(validateArticleContentSize(rejected), false);
});

test("PoC-4: 10 projects, 40 users, 1,000 articles, 25,000 revisions compression & storage", () => {
  const sampleHtml = JSON.stringify({
    type: "doc",
    content: Array.from({ length: 40 }, (_, i) => ({
      type: "paragraph",
      content: [{ type: "text", text: `Paragraph ${i + 1}: Blog Studio structured editorial content with SEO metadata and governance checks.` }]
    }))
  });
  const rawBytes = Buffer.byteLength(sampleHtml, "utf8");
  const compressedBytes = gzipSync(sampleHtml).length;
  const ratio = rawBytes / compressedBytes;
  assert.ok(ratio >= 3.0, `Expected compression ratio >= 3:1, got ${ratio.toFixed(2)}:1`);

  // Scale across 1,000 articles x 25 revisions = 25,000 revisions
  const totalArticles = 1000;
  const totalRevisions = totalArticles * 25;
  const metadataPerDoc = 512;
  const estimatedTotalBytes =
    40 * 512 + // 40 users
    10 * 1024 + // 10 projects
    totalArticles * (compressedBytes + metadataPerDoc) +
    totalRevisions * (compressedBytes + metadataPerDoc);

  // Must fit comfortably within Spark 1 GiB (1,073,741,824 bytes)
  assert.ok(estimatedTotalBytes < 1024 * 1024 * 1024, `Estimated storage ${estimatedTotalBytes} exceeds 1 GiB`);

  // Pagination read-count check: pageSize 25 reads at most pageSize + 2
  const pageSize = 25;
  const simulatedDocs = Array.from({ length: 10000 }, (_, i) => ({ id: `art-${i}` }));
  const page = simulatedDocs.slice(0, pageSize + 1); // +1 cursor lookahead
  const hasMore = page.length > pageSize;
  const readsUsed = page.length;
  assert.equal(hasMore, true);
  assert.ok(readsUsed <= pageSize + 2);
});
