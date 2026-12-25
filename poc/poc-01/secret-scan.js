import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const IGNORE_DIRS = new Set([".git", "node_modules", ".wrangler"]);
const PATTERNS = [
  { name: "Private Key PEM", regex: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\r\n\\n]+[A-Za-z0-9+/=]{16,}/g },
  { name: "Service Account Private Key Field", regex: /"private_key"\s*:\s*"-----BEGIN/g },
  { name: "Google API Key", regex: /AIza[0-9A-Za-z\-_]{35}/g },
  { name: "GitHub PAT", regex: /(?:ghp_|github_pat_)[0-9A-Za-z_]{20,}/g },
  { name: "Hardcoded Bearer JWT", regex: /Bearer\s+eyJ[0-9A-Za-z\-_]+\.[0-9A-Za-z\-_]+\.[0-9A-Za-z\-_]+/g }
];

function walk(dir, files = []) {
  for (const entry of readdirSync(dir)) {
    if (IGNORE_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      walk(full, files);
    } else if (st.isFile()) {
      files.push(full);
    }
  }
  return files;
}

const files = walk(".");
const findings = [];
for (const file of files) {
  if (file.endsWith("secret-scan.js")) continue;
  const content = readFileSync(file, "utf8");
  for (const p of PATTERNS) {
    const matches = content.match(p.regex);
    if (matches) {
      findings.push({ file, pattern: p.name, count: matches.length });
    }
  }
}

const report = {
  timestamp: new Date().toISOString(),
  scannedFiles: files.length,
  findingCount: findings.length,
  findings
};

mkdirSync("evidence/poc-01", { recursive: true });
writeFileSync("evidence/poc-01/secret-scan.json", JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (findings.length > 0) {
  process.exit(1);
}
