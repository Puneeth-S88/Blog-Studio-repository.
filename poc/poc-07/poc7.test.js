import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { computeNormalizedScore, evaluateSeo, scoreToBand } from "../../packages/seo-engine/src/seoEngine.js";

function makeWords(count, base = "analytics") {
  const words = [];
  for (let i = 0; i < count; i += 1) {
    if (i > 0 && i % 15 === 0) words.push("platform.");
    else words.push(i % 7 === 0 ? base : "cloud");
  }
  return words.join(" ") + ".";
}

function makeOptimalArticle(overrides = {}) {
  const kw = "blog studio";
  const bodyText =
    `Using ${kw} improves editorial governance across distributed teams. ` +
    makeWords(320, "workflow") +
    ` Teams adopting ${kw} measure editorial quality with deterministic checks, ` +
    `structured metadata, and content governance.`;

  return {
    title: `Complete Guide to ${kw} Governance`,
    focusKeyword: kw,
    seoTitle: `Complete Guide to ${kw} Governance`,
    metaDescription: "Learn how Blog Studio improves editorial governance, SEO scoring, and team workflows across projects.",
    slug: "blog-studio-governance-guide",
    bodyText,
    headings: [
      { level: 2, text: "Editorial Workflow" },
      { level: 3, text: "Governance Controls" }
    ],
    images: [{ alt: "Blog Studio workflow diagram", fileName: "diagram.png" }],
    internalLinks: [
      { href: "/articles/getting-started", resolves: true },
      { href: "/articles/roles-matrix", resolves: true }
    ],
    externalLinks: [{ href: "https://example.org/seo-standards" }],
    openGraph: {
      title: "Blog Studio Governance",
      description: "Editorial governance and deterministic SEO scoring.",
      imageAssetId: "media-1",
      imageAlt: "Governance diagram"
    },
    canonicalUrl: "https://blog.example.com/blog-studio-governance-guide",
    structuredData: {
      type: "Article",
      headline: "Complete Guide to Blog Studio Governance",
      datePublished: "2026-12-20T00:00:00Z",
      authorName: "Editorial Team",
      image: "https://blog.example.com/img.png",
      publisher: "Blog Studio"
    },
    supportingTerms: ["editorial", "governance", "metadata"],
    ...overrides
  };
}

const FULL_CTX = {
  requireExternalLinks: true,
  socialPreviewEnabled: true,
  canonicalRequired: true,
  allowedCanonicalHosts: ["blog.example.com"],
  structuredDataRequired: true
};

test("PoC-7: Worked test vectors TV-1, TV-2, TV-3 and half-up boundary rounding", () => {
  // TV-1: 78/100 -> 78 Yellow
  assert.equal(computeNormalizedScore(78 * 2, 100 * 2), 78);
  assert.equal(scoreToBand(78), "Yellow");

  // TV-2: 67.5/74 -> 91.22 -> 91 Green
  assert.equal(computeNormalizedScore(67.5 * 2, 74 * 2), 91);
  assert.equal(scoreToBand(91), "Green");

  // TV-3: 79.5/100 -> 80 Green (half rounds up)
  assert.equal(computeNormalizedScore(79.5 * 2, 100 * 2), 80);
  assert.equal(scoreToBand(80), "Green");

  // Boundary 49.5 -> 50 Yellow; 100 -> 100 Green
  assert.equal(computeNormalizedScore(49.5 * 2, 100 * 2), 50);
  assert.equal(scoreToBand(50), "Yellow");
  assert.equal(computeNormalizedScore(100 * 2, 100 * 2), 100);
  assert.equal(scoreToBand(100), "Green");
});

test("PoC-7: Not Applicable checks are excluded from denominator", () => {
  const shortNoImg = makeOptimalArticle({
    bodyText: "Blog studio short article about blog studio workflows.",
    images: [],
    canonicalUrl: "",
    structuredData: null
  });
  const res = evaluateSeo(shortNoImg, {
    requireExternalLinks: false,
    socialPreviewEnabled: false,
    canonicalRequired: false,
    structuredDataRequired: false
  });
  // Applicable: 01(10), 02(10), 03(8), 04(7), 05(10), 06(10) = 55
  assert.equal(res.applicableWeight, 55);
  assert.equal(res.excludedChecks.length, 7);
});

test("PoC-7: 40-article corpus, 100-run determinism, and 3,000-word p95 <= 300 ms", () => {
  // 40-article corpus across Green, Yellow, Red, and N/A profiles
  for (let i = 0; i < 40; i += 1) {
    const art = i < 15
      ? makeOptimalArticle({ slug: `article-${i}` })
      : i < 30
        ? makeOptimalArticle({ seoTitle: "Short", metaDescription: "Too short", slug: `article-${i}` })
        : makeOptimalArticle({ focusKeyword: "", seoTitle: "", metaDescription: "", slug: "BAD SLUG!", headings: [] });
    const out = evaluateSeo(art, FULL_CTX);
    assert.ok(out.score >= 0 && out.score <= 100);
    assert.equal(out.checks.length, 13);
  }

  // 100 repeated runs produce identical output
  const sample = makeOptimalArticle();
  const baseline = JSON.stringify(evaluateSeo(sample, FULL_CTX));
  for (let i = 0; i < 100; i += 1) {
    assert.equal(JSON.stringify(evaluateSeo(sample, FULL_CTX)), baseline);
  }

  // 3,000-word performance benchmark
  const largeArticle = makeOptimalArticle({
    bodyText: `blog studio ${makeWords(3000, "workflow")} blog studio editorial governance metadata`
  });
  const times = [];
  for (let i = 0; i < 50; i += 1) {
    const t0 = performance.now();
    evaluateSeo(largeArticle, FULL_CTX);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.ceil(0.95 * times.length) - 1];
  assert.ok(p95 <= 300, `Expected p95 <= 300 ms, got ${p95}`);
});
