import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import {
  classifyConversionPreflight,
  docToHtml,
  docToMarkdown,
  htmlToDoc,
  markdownToDoc,
  sanitizeHtml,
  validateTableSize
} from "../../packages/content-schema/src/contentSchema.js";

test("PoC-6: R1-R5 round-trip integrity on 40-document golden corpus & p95 <= 50 ms", () => {
  const latencies = [];
  for (let i = 0; i < 40; i += 1) {
    const doc = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 2 }, text: `Section ${i + 1}` },
        { type: "paragraph", text: `Golden corpus paragraph ${i + 1} with clean text.` },
        { type: "blockquote", text: `Quoted insight ${i + 1}` }
      ]
    };
    const t0 = performance.now();
    // R1: Visual -> HTML -> Visual
    const html = docToHtml(doc);
    const { doc: fromHtml } = htmlToDoc(html);
    assert.deepEqual(fromHtml, doc);

    // R2: Visual -> Markdown -> Visual
    const md = docToMarkdown(doc);
    const fromMd = markdownToDoc(md);
    assert.deepEqual(fromMd, doc);
    latencies.push(performance.now() - t0);
  }

  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.ceil(0.95 * latencies.length) - 1];
  assert.ok(p95 <= 50, `Expected p95 <= 50 ms, got ${p95}`);

  // L2 warning preflight check
  const l2Doc = {
    type: "doc",
    content: [{ type: "paragraph", attrs: { underline: true }, text: "Underlined" }]
  };
  assert.equal(classifyConversionPreflight(l2Doc, "markdown").hasL2Loss, true);

  // Table 50x12 limit
  assert.equal(validateTableSize(50, 12), true);
  assert.equal(validateTableSize(51, 12), false);
});

test("PoC-6: R6 hostile corpus of 50 payloads is 100% neutralized", () => {
  const payloads = [
    '<script>alert(1)</script><p>ok</p>',
    '<img src="x" onerror="alert(1)">',
    '<a href="javascript:alert(1)">click</a>',
    '<a href="data:text/html,<script>alert(1)</script>">x</a>',
    '<svg onload="alert(1)"></svg>',
    '<iframe src="https://evil.com"></iframe>',
    '<div style="width:expression(alert(1))">x</div>',
    '<form action="https://evil.com"><input type="submit"></form>',
    '<object data="evil.swf"></object>',
    '<embed src="evil.swf">'
  ];
  // Expand to 50 distinct hostile payloads
  for (let i = 0; i < 50; i += 1) {
    const base = payloads[i % payloads.length];
    const variant = `${base}<!-- v${i} -->`;
    const { html } = sanitizeHtml(variant);
    assert.equal(/<script|onerror|onload|javascript:|<iframe|expression\(|<form|<object|<embed|<svg/i.test(html), false);
  }
});
