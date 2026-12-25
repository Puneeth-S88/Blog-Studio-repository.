/**
 * Blog Studio SEO Scoring Engine (TRD Section 9.3 & 9.4)
 * Implements all 13 deterministic checks, N/A exclusion, and integer half-up rounding.
 */

export const ENGINE_VERSION = "1.0.0";
export const CHECKLIST_VERSION = "TRD-v1.3-S9.4";

const STOP_WORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "by", "for", "from",
  "has", "he", "in", "is", "it", "its", "of", "on", "that", "the",
  "to", "was", "were", "will", "with"
]);

const GENERIC_ALT_WORDS = new Set(["image", "photo", "picture", "img"]);

export function normalizeWords(text) {
  if (!text || typeof text !== "string") return [];
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s'-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
}

export function countKeywordOccurrences(text, keyword) {
  if (!text || !keyword) return 0;
  const escaped = keyword.trim().toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  if (!escaped) return 0;
  const re = new RegExp(`\\b${escaped}\\b`, "gi");
  const matches = text.toLowerCase().match(re);
  return matches ? matches.length : 0;
}

export function splitSentences(text) {
  if (!text || !text.trim()) return [];
  return text
    .split(/[.!?]+(?:\s+|$)/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function makeResult(id, weight, status, reason, action, affectedRef = null) {
  const earned2 = status === "Pass" ? weight * 2 : status === "Partial" ? weight : 0;
  const available2 = status === "Not Applicable" ? 0 : weight * 2;
  return {
    id,
    weight,
    status,
    earnedPoints: earned2 / 2,
    availablePoints: available2 / 2,
    earned2,
    available2,
    reason,
    recommendedAction: status === "Pass" || status === "Not Applicable" ? null : action,
    affectedRef
  };
}

/**
 * Computes the rounded integer score using doubled integer arithmetic (TRD 9.3).
 */
export function computeNormalizedScore(earned2, applicable2) {
  if (applicable2 <= 0) return 0;
  const raw = Math.floor((200 * earned2 + applicable2) / (2 * applicable2));
  return Math.min(100, Math.max(0, raw));
}

export function scoreToBand(score) {
  if (score >= 80) return "Green";
  if (score >= 50) return "Yellow";
  return "Red";
}

/**
 * Evaluates an article against all 13 TRD Section 9.4 checks.
 */
export function evaluateSeo(article, context = {}) {
  const {
    title = "",
    bodyText = "",
    paragraphs = [],
    headings = [], // [{ level: 1..6, text: string }]
    images = [], // [{ alt: string, decorative?: boolean, fileName?: string }]
    internalLinks = [], // [{ href: string, resolves?: boolean }]
    externalLinks = [], // [{ href: string }]
    focusKeyword = "",
    seoTitle = "",
    metaDescription = "",
    slug = "",
    openGraph = {}, // { title, description, imageAssetId, imageAlt }
    canonicalUrl = "",
    structuredData = null, // { type, headline, datePublished, authorName, image, publisher }
    supportingTerms = []
  } = article;

  const {
    existingSeoTitles = [],
    existingMetaDescriptions = [],
    existingSlugs = [],
    existingCanonicals = [],
    requireExternalLinks = false,
    socialPreviewEnabled = false,
    canonicalRequired = false,
    allowedCanonicalHosts = [],
    structuredDataRequired = false
  } = context;

  const bodyWords = normalizeWords(bodyText);
  const wordCount = bodyWords.length;
  const kw = (focusKeyword || "").trim();
  const kwWords = normalizeWords(kw);

  const checks = [];

  // SEO-01: Focus keyword (10)
  {
    const action = "Add the focus keyword to the first paragraph or title and use it naturally.";
    if (!kw) {
      checks.push(makeResult("SEO-01", 10, "Fail", "Focus keyword is not set", action));
    } else {
      const validKwLen = kwWords.length >= 1 && kwWords.length <= 6 && kw.length <= 60;
      const first100 = bodyWords.slice(0, 100).join(" ");
      const inH1OrFirst100 = countKeywordOccurrences(title, kw) > 0 || countKeywordOccurrences(first100, kw) > 0;
      const bodyHits = countKeywordOccurrences(bodyText, kw);
      const totalHits = bodyHits + countKeywordOccurrences(title, kw);
      const minHits = wordCount >= 300 ? 2 : 1;
      if (validKwLen && inH1OrFirst100 && bodyHits >= minHits) {
        checks.push(makeResult("SEO-01", 10, "Pass", "Focus keyword meets placement and frequency criteria", action));
      } else if (totalHits >= 1) {
        checks.push(makeResult("SEO-01", 10, "Partial", "Focus keyword found but placement, length, or frequency incomplete", action));
      } else {
        checks.push(makeResult("SEO-01", 10, "Fail", "Focus keyword not found in title or body", action));
      }
    }
  }

  // SEO-02: SEO title (10)
  {
    const action = "Rewrite the SEO title to 30 to 60 characters with the keyword.";
    const t = (seoTitle || "").trim();
    if (!t || t.length < 20 || t.length > 70) {
      checks.push(makeResult("SEO-02", 10, "Fail", "SEO title absent or outside 20-70 char range", action));
    } else {
      let deviations = 0;
      if (t.length < 30 || t.length > 60) deviations += 1;
      if (!kw || countKeywordOccurrences(t, kw) === 0) deviations += 1;
      if (existingSeoTitles.some((x) => x.toLowerCase() === t.toLowerCase())) deviations += 1;
      if (deviations === 0) {
        checks.push(makeResult("SEO-02", 10, "Pass", "SEO title length, keyword, and uniqueness valid", action));
      } else if (deviations === 1) {
        checks.push(makeResult("SEO-02", 10, "Partial", "SEO title has one deviation from optimal criteria", action));
      } else {
        checks.push(makeResult("SEO-02", 10, "Fail", "SEO title has two or more deviations", action));
      }
    }
  }

  // SEO-03: Meta description (8)
  {
    const action = "Write a unique description of 70 to 160 characters.";
    const d = (metaDescription || "").trim();
    if (!d || d.length < 50 || d.length > 200) {
      checks.push(makeResult("SEO-03", 8, "Fail", "Meta description absent or outside 50-200 char range", action));
    } else {
      let deviations = 0;
      if (d.length < 70 || d.length > 160) deviations += 1;
      if (existingMetaDescriptions.some((x) => x.toLowerCase() === d.toLowerCase())) deviations += 1;
      if (deviations === 0) {
        checks.push(makeResult("SEO-03", 8, "Pass", "Meta description length and uniqueness valid", action));
      } else if (deviations === 1) {
        checks.push(makeResult("SEO-03", 8, "Partial", "Meta description has one deviation", action));
      } else {
        checks.push(makeResult("SEO-03", 8, "Fail", "Meta description has two or more deviations", action));
      }
    }
  }

  // SEO-04: URL slug (7)
  {
    const action = "Shorten the slug and include the main keyword words.";
    const s = (slug || "").trim();
    if (!s || !/^[a-z0-9-]+$/.test(s)) {
      checks.push(makeResult("SEO-04", 7, "Fail", "Slug empty or contains invalid characters", action));
    } else {
      const slugWords = s.split("-").filter(Boolean);
      const nonStopKw = kwWords.filter((w) => !STOP_WORDS.has(w));
      const matchedKw = nonStopKw.filter((w) => slugWords.includes(w));
      let deviations = 0;
      if (s.length > 60 || slugWords.length > 6) deviations += 1;
      if (nonStopKw.length > 0 && matchedKw.length < Math.ceil(nonStopKw.length / 2)) deviations += 1;
      if (existingSlugs.includes(s)) deviations += 1;
      if (deviations === 0) {
        checks.push(makeResult("SEO-04", 7, "Pass", "URL slug valid and contains keyword tokens", action));
      } else if (deviations === 1) {
        checks.push(makeResult("SEO-04", 7, "Partial", "URL slug has one deviation", action));
      } else {
        checks.push(makeResult("SEO-04", 7, "Fail", "URL slug has two or more deviations", action));
      }
    }
  }

  // SEO-05: Heading hierarchy (10)
  {
    const action = "Use one H1 and nest headings without skipping levels.";
    const bodyH1Count = headings.filter((h) => h.level === 1).length;
    const totalH1 = (title.trim() ? 1 : 0) + bodyH1Count;
    if (totalH1 !== 1) {
      checks.push(makeResult("SEO-05", 10, "Fail", `Expected exactly 1 H1, found ${totalH1}`, action));
    } else {
      let defects = 0;
      let prevLevel = 1;
      for (let i = 0; i < headings.length; i += 1) {
        const lvl = headings[i].level;
        if (i === 0 && lvl !== 2) defects += 1;
        if (lvl - prevLevel > 1) defects += 1;
        prevLevel = lvl;
      }
      const h2Count = headings.filter((h) => h.level === 2).length;
      if (wordCount >= 600 && h2Count < 2) defects += 1;
      if (defects === 0) {
        checks.push(makeResult("SEO-05", 10, "Pass", "Heading hierarchy is valid", action));
      } else if (defects === 1) {
        checks.push(makeResult("SEO-05", 10, "Partial", "Heading hierarchy has one defect", action));
      } else {
        checks.push(makeResult("SEO-05", 10, "Fail", "Heading hierarchy has multiple defects", action));
      }
    }
  }

  // SEO-06: Readability and structure (10)
  {
    const action = "Shorten long sentences and paragraphs; add headings.";
    const sentences = splitSentences(bodyText);
    const avgSentenceLen = sentences.length > 0 ? wordCount / sentences.length : 0;
    const paraList = paragraphs.length > 0 ? paragraphs : bodyText.split(/\n\s*\n/).filter(Boolean);
    const maxParaWords = paraList.reduce((max, p) => Math.max(max, normalizeWords(p).length), 0);
    const headingsPer300 = wordCount >= 300 ? headings.length >= Math.floor(wordCount / 300) : true;

    let met = 0;
    if (sentences.length > 0 && avgSentenceLen <= 22) met += 1;
    if (maxParaWords <= 150) met += 1;
    if (headingsPer300) met += 1;
    if (wordCount >= 300) met += 1;

    if (met === 4) {
      checks.push(makeResult("SEO-06", 10, "Pass", "Readability and structure criteria met", action));
    } else if (met >= 2) {
      checks.push(makeResult("SEO-06", 10, "Partial", `${met}/4 readability criteria met`, action));
    } else {
      checks.push(makeResult("SEO-06", 10, "Fail", `${met}/4 readability criteria met`, action));
    }
  }

  // SEO-07: Image alt text (10)
  {
    const action = "Add descriptive alt text or mark purely decorative images.";
    if (images.length === 0) {
      checks.push(makeResult("SEO-07", 10, "Not Applicable", "no images", action));
    } else {
      let compliant = 0;
      for (const img of images) {
        const alt = (img.alt || "").trim();
        if (img.decorative) {
          if (alt === "") compliant += 1;
        } else {
          const isGeneric = GENERIC_ALT_WORDS.has(alt.toLowerCase());
          const isFileName = img.fileName && alt.toLowerCase() === img.fileName.toLowerCase();
          if (alt.length >= 5 && alt.length <= 125 && !isGeneric && !isFileName) {
            compliant += 1;
          }
        }
      }
      const ratio = compliant / images.length;
      if (ratio === 1) {
        checks.push(makeResult("SEO-07", 10, "Pass", "All images have compliant alt text", action));
      } else if (ratio >= 0.5) {
        checks.push(makeResult("SEO-07", 10, "Partial", `${compliant}/${images.length} images compliant`, action));
      } else {
        checks.push(makeResult("SEO-07", 10, "Fail", `${compliant}/${images.length} images compliant`, action));
      }
    }
  }

  // SEO-08: Internal links (8)
  {
    const action = "Link to related articles in the same project or site.";
    if (wordCount < 300) {
      checks.push(makeResult("SEO-08", 8, "Not Applicable", "short content", action));
    } else if (internalLinks.length === 0) {
      checks.push(makeResult("SEO-08", 8, "Fail", "No internal links present", action));
    } else {
      const resolved = internalLinks.filter((l) => l.resolves !== false).length;
      const ratio = resolved / internalLinks.length;
      if (internalLinks.length >= 2 && ratio === 1) {
        checks.push(makeResult("SEO-08", 8, "Pass", "Internal links present and valid", action));
      } else if (internalLinks.length === 1 || ratio >= 0.5) {
        checks.push(makeResult("SEO-08", 8, "Partial", "Internal links partially compliant", action));
      } else {
        checks.push(makeResult("SEO-08", 8, "Fail", "Under 50% of internal links resolve", action));
      }
    }
  }

  // SEO-09: External links (5)
  {
    const action = "Add a relevant external source using an https link.";
    if (wordCount < 300 || !requireExternalLinks) {
      checks.push(makeResult("SEO-09", 5, "Not Applicable", "short content or external links not required", action));
    } else if (externalLinks.length === 0) {
      checks.push(makeResult("SEO-09", 5, "Fail", "No external links present", action));
    } else {
      const validCount = externalLinks.filter((l) => {
        try {
          const u = new URL(l.href);
          return u.protocol === "https:";
        } catch {
          return false;
        }
      }).length;
      const ratio = validCount / externalLinks.length;
      if (ratio === 1) {
        checks.push(makeResult("SEO-09", 5, "Pass", "All external links use valid https URLs", action));
      } else if (ratio >= 0.5) {
        checks.push(makeResult("SEO-09", 5, "Partial", "At least 50% of external links valid", action));
      } else {
        checks.push(makeResult("SEO-09", 5, "Fail", "Under 50% of external links valid", action));
      }
    }
  }

  // SEO-10: Open Graph (6)
  {
    const action = "Complete the social title, description and image.";
    if (!socialPreviewEnabled) {
      checks.push(makeResult("SEO-10", 6, "Not Applicable", "project setting", action));
    } else {
      let present = 0;
      if (openGraph.title && openGraph.title.trim().length <= 70) present += 1;
      if (openGraph.description && openGraph.description.trim().length <= 200) present += 1;
      if (openGraph.imageAssetId && openGraph.imageAlt) present += 1;
      if (present === 3) {
        checks.push(makeResult("SEO-10", 6, "Pass", "Open Graph fields complete", action));
      } else if (present === 2) {
        checks.push(makeResult("SEO-10", 6, "Partial", "Two of three Open Graph fields present", action));
      } else {
        checks.push(makeResult("SEO-10", 6, "Fail", "One or fewer Open Graph fields present", action));
      }
    }
  }

  // SEO-11: Canonical URL (5)
  {
    const action = "Enter an absolute https canonical URL on an allowed host.";
    const c = (canonicalUrl || "").trim();
    if (!c && !canonicalRequired) {
      checks.push(makeResult("SEO-11", 5, "Not Applicable", "canonical not set or required", action));
    } else if (!c) {
      checks.push(makeResult("SEO-11", 5, "Fail", "Canonical URL required but missing", action));
    } else {
      let parsed = null;
      try {
        parsed = new URL(c);
      } catch {
        parsed = null;
      }
      if (!parsed || parsed.protocol !== "https:" || parsed.hash || existingCanonicals.includes(c)) {
        checks.push(makeResult("SEO-11", 5, "Fail", "Invalid, non-https, fragment, or duplicate canonical URL", action));
      } else {
        const hostAllowed = allowedCanonicalHosts.length === 0 || allowedCanonicalHosts.includes(parsed.host);
        const hasQuery = Boolean(parsed.search);
        if (hostAllowed && !hasQuery) {
          checks.push(makeResult("SEO-11", 5, "Pass", "Canonical URL valid", action));
        } else {
          checks.push(makeResult("SEO-11", 5, "Partial", "Canonical URL host not in allow-list or contains query", action));
        }
      }
    }
  }

  // SEO-12: Structured data (5)
  {
    const action = "Complete the required structured-data fields.";
    if (!structuredData?.type && !structuredDataRequired) {
      checks.push(makeResult("SEO-12", 5, "Not Applicable", "structured data not selected or required", action));
    } else if (
      !structuredData?.headline ||
      structuredData.headline.length > 110 ||
      !structuredData.datePublished ||
      Number.isNaN(Date.parse(structuredData.datePublished)) ||
      !structuredData.authorName
    ) {
      checks.push(makeResult("SEO-12", 5, "Fail", "Required structured-data properties missing or invalid", action));
    } else if (!structuredData.image || !structuredData.publisher) {
      checks.push(makeResult("SEO-12", 5, "Partial", "Recommended structured-data property missing", action));
    } else {
      checks.push(makeResult("SEO-12", 5, "Pass", "Structured data valid", action));
    }
  }

  // SEO-13: Supporting terms and intent proxy (6)
  {
    const action = "Add supporting terms and reduce repetition.";
    if (wordCount < 300) {
      checks.push(makeResult("SEO-13", 6, "Not Applicable", "short content", action));
    } else if (!kw) {
      checks.push(makeResult("SEO-13", 6, "Fail", "Focus keyword not set", action));
    } else {
      const kwHits = countKeywordOccurrences(bodyText, kw);
      const densityPct = (kwHits * kwWords.length * 100) / wordCount;
      const foundTerms = supportingTerms.filter((t) => countKeywordOccurrences(bodyText, t) > 0).length;
      const overusedSentence = splitSentences(bodyText).some((s) => countKeywordOccurrences(s, kw) > 2);

      if (densityPct >= 0.5 && densityPct <= 2.5 && foundTerms >= 3 && !overusedSentence) {
        checks.push(makeResult("SEO-13", 6, "Pass", "Supporting terms and keyword density optimal", action));
      } else if (densityPct > 3.5 || (densityPct < 0.5 && foundTerms === 0)) {
        checks.push(makeResult("SEO-13", 6, "Fail", "Density out of range or no supporting terms found", action));
      } else if (densityPct >= 0.5 && densityPct <= 3.5) {
        checks.push(makeResult("SEO-13", 6, "Partial", "One intent-proxy condition missed", action));
      } else {
        checks.push(makeResult("SEO-13", 6, "Fail", "Intent-proxy conditions not met", action));
      }
    }
  }

  const earned2 = checks.reduce((sum, c) => sum + c.earned2, 0);
  const applicable2 = checks.reduce((sum, c) => sum + c.available2, 0);
  const score = computeNormalizedScore(earned2, applicable2);
  const band = scoreToBand(score);

  return {
    score,
    band,
    earnedPoints: earned2 / 2,
    applicableWeight: applicable2 / 2,
    checks,
    excludedChecks: checks
      .filter((c) => c.status === "Not Applicable")
      .map((c) => ({ id: c.id, reason: c.reason })),
    checklistVersion: CHECKLIST_VERSION,
    engineVersion: ENGINE_VERSION
  };
}
