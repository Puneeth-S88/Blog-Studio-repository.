/**
 * Blog Studio Canonical Content Schema, Sanitizer & Round-Trip Converter (TRD Section 10 & PoC-6).
 */

const ALLOWED_TAGS = new Set([
  "p", "br", "h1", "h2", "h3", "h4", "h5", "h6",
  "strong", "b", "em", "i", "code", "pre", "s", "del",
  "u", "mark", "ul", "ol", "li", "blockquote", "hr",
  "a", "img", "table", "thead", "tbody", "tr", "th", "td"
]);

export function sanitizeHtml(html) {
  const removed = [];
  let clean = html
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, () => { removed.push("script"); return ""; })
    .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, () => { removed.push("style"); return ""; })
    .replace(/<iframe[\s\S]*?>[\s\S]*?<\/iframe>/gi, () => { removed.push("iframe"); return ""; })
    .replace(/<(?:object|form|svg)[\s\S]*?<\/(?:object|form|svg)>/gi, (m) => {
      removed.push(m.slice(1, 8));
      return "";
    })
    .replace(/<(?:embed|input|button|object|form|svg)\b[^>]*\/?>/gi, (m) => {
      removed.push(m.slice(1, 8));
      return "";
    })
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, () => { removed.push("event-handler"); return ""; })
    .replace(/(?:href|src)\s*=\s*(['"])\s*(?:javascript|data|vbscript):[\s\S]*?\1/gi, () => {
      removed.push("unsafe-url");
      return 'href="#"';
    })
    .replace(/style\s*=\s*(['"])[\s\S]*?expression\([\s\S]*?\1/gi, () => {
      removed.push("css-expression");
      return "";
    });

  return { html: clean, removed };
}

export function classifyConversionPreflight(doc, targetMode) {
  const warnings = [];
  if (targetMode === "markdown") {
    for (const node of doc.content || []) {
      if (node.attrs?.align || node.attrs?.underline || node.attrs?.highlight) {
        warnings.push({ class: "L2", feature: "formatting", nodeType: node.type });
      }
      if (node.type === "table" && node.attrs?.mergedCells) {
        warnings.push({ class: "L2", feature: "merged-cells", nodeType: "table" });
      }
    }
  }
  return { warnings, hasL2Loss: warnings.length > 0 };
}

export function validateTableSize(rows, cols) {
  return rows <= 50 && cols <= 12;
}

export function docToHtml(doc) {
  return (doc.content || []).map((node) => {
    if (node.type === "heading") {
      const lvl = Math.min(6, Math.max(1, node.attrs?.level || 2));
      return `<h${lvl}>${escapeHtml(node.text || "")}</h${lvl}>`;
    }
    if (node.type === "paragraph") {
      return `<p>${escapeHtml(node.text || "")}</p>`;
    }
    if (node.type === "blockquote") {
      return `<blockquote><p>${escapeHtml(node.text || "")}</p></blockquote>`;
    }
    if (node.type === "codeBlock") {
      return `<pre><code>${escapeHtml(node.text || "")}</code></pre>`;
    }
    return "";
  }).join("\n");
}

export function htmlToDoc(html) {
  const { html: clean, removed } = sanitizeHtml(html);
  const content = [];
  const blockRe = /<(h[1-6]|p|blockquote|pre)[^>]*>([\s\S]*?)<\/\1>/gi;
  let match;
  while ((match = blockRe.exec(clean)) !== null) {
    const tag = match[1].toLowerCase();
    const inner = match[2].replace(/<[^>]+>/g, "").trim();
    if (tag.startsWith("h")) {
      content.push({ type: "heading", attrs: { level: Number(tag[1]) }, text: unescapeHtml(inner) });
    } else if (tag === "blockquote") {
      content.push({ type: "blockquote", text: unescapeHtml(inner) });
    } else if (tag === "pre") {
      content.push({ type: "codeBlock", text: unescapeHtml(inner) });
    } else {
      content.push({ type: "paragraph", text: unescapeHtml(inner) });
    }
  }
  return { doc: { type: "doc", content }, removed };
}

export function docToMarkdown(doc) {
  return (doc.content || []).map((node) => {
    if (node.type === "heading") return `${"#".repeat(node.attrs?.level || 2)} ${node.text || ""}`;
    if (node.type === "blockquote") return `> ${node.text || ""}`;
    if (node.type === "codeBlock") return `\`\`\`\n${node.text || ""}\n\`\`\``;
    return node.text || "";
  }).join("\n\n");
}

export function markdownToDoc(md) {
  const content = [];
  for (const block of md.split(/\n\s*\n/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    const h = trimmed.match(/^(#{1,6})\s+([\s\S]+)$/);
    if (h) {
      content.push({ type: "heading", attrs: { level: h[1].length }, text: h[2].trim() });
    } else if (trimmed.startsWith("> ")) {
      content.push({ type: "blockquote", text: trimmed.slice(2).trim() });
    } else if (trimmed.startsWith("```") && trimmed.endsWith("```")) {
      content.push({ type: "codeBlock", text: trimmed.slice(3, -3).trim() });
    } else {
      content.push({ type: "paragraph", text: trimmed });
    }
  }
  return { type: "doc", content };
}

function escapeHtml(s) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function unescapeHtml(s) {
  return s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}
