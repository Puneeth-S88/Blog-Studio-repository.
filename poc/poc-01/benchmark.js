import { mkdirSync, writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { createApp } from "../../worker/src/index.js";
import { InMemoryFirestoreStore } from "../../worker/src/services/memoryStore.js";
import { RateAndQuotaTracker } from "../../worker/src/utils/rateLimit.js";
import { uint8ArrayToBase64Url } from "../../worker/src/utils/crypto.js";

const PROJECT_ID = "blog-studio-bench";
const ITERATIONS = 1000;
const textEncoder = new TextEncoder();

async function createSigner() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    },
    false,
    ["sign", "verify"]
  );
  const now = Math.floor(Date.now() / 1000);
  const h = uint8ArrayToBase64Url(textEncoder.encode(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "bench-k1" })));
  const p = uint8ArrayToBase64Url(textEncoder.encode(JSON.stringify({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    sub: "super-1",
    iat: now - 10,
    exp: now + 3600
  })));
  const sig = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, pair.privateKey, textEncoder.encode(`${h}.${p}`));
  return {
    publicKey: pair.publicKey,
    token: `${h}.${p}.${uint8ArrayToBase64Url(new Uint8Array(sig))}`
  };
}

function percentile(sorted, p) {
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(3));
}

async function runBench(name, fn) {
  const timings = [];
  let errors = 0;
  for (let i = 0; i < ITERATIONS; i += 1) {
    const start = performance.now();
    const res = await fn(i);
    const elapsed = performance.now() - start;
    timings.push(elapsed);
    if (res.status >= 400) errors += 1;
  }
  timings.sort((a, b) => a - b);
  return {
    endpoint: name,
    requests: ITERATIONS,
    errors,
    p50Ms: percentile(timings, 50),
    p95Ms: percentile(timings, 95),
    p99Ms: percentile(timings, 99),
    maxMs: Number(timings[timings.length - 1].toFixed(3))
  };
}

async function main() {
  const { publicKey, token } = await createSigner();
  const store = new InMemoryFirestoreStore();
  store.docs.set("users/super-1", {
    data: { email: "super@example.com", organizationRole: "Super Admin", accountStatus: "Active", sessionEpoch: 1 },
    updateTime: "v-1"
  });
  store.docs.set("users/target-1", {
    data: { email: "t@example.com", organizationRole: "Member", accountStatus: "Active", sessionEpoch: 1 },
    updateTime: "v-2"
  });

  const app = createApp({
    storeFactory: () => store,
    jwksProvider: { async getKey() { return publicKey; } },
    rateTracker: new RateAndQuotaTracker({ perMinuteLimit: 100000, dailyLimit: 1000000 })
  });
  const env = { FIREBASE_PROJECT_ID: PROJECT_ID };
  const authHeaders = { authorization: `Bearer ${token}` };

  const results = [];
  results.push(await runBench("GET /health", () => app.handle(new Request("https://w.local/health"), env)));
  results.push(await runBench("POST /auth/verify", () =>
    app.handle(new Request("https://w.local/auth/verify", { method: "POST", headers: authHeaders }), env)
  ));
  results.push(await runBench("POST /users", (i) =>
    app.handle(new Request("https://w.local/users", {
      method: "POST",
      headers: { ...authHeaders, "x-request-id": `b-user-${i}`, "content-type": "application/json" },
      body: JSON.stringify({ uid: `bu-${i}`, email: `bu-${i}@example.com`, organizationRole: "Member" })
    }), env)
  ));
  results.push(await runBench("POST /users/:id/status", (i) =>
    app.handle(new Request("https://w.local/users/target-1/status", {
      method: "POST",
      headers: { ...authHeaders, "x-request-id": `b-stat-${i}`, "content-type": "application/json" },
      body: JSON.stringify({ accountStatus: i % 2 === 0 ? "Suspended" : "Active" })
    }), env)
  ));
  results.push(await runBench("PUT /projects/:p/members/:uid", (i) =>
    app.handle(new Request("https://w.local/projects/proj-1/members/target-1", {
      method: "PUT",
      headers: { ...authHeaders, "x-request-id": `b-mem-${i}`, "content-type": "application/json" },
      body: JSON.stringify({ projectRole: "Editor" })
    }), env)
  ));
  results.push(await runBench("POST /reviews/:r/decision", (i) =>
    app.handle(new Request(`https://w.local/reviews/rev-${i}/decision`, {
      method: "POST",
      headers: { ...authHeaders, "x-request-id": `b-rev-${i}`, "content-type": "application/json" },
      body: JSON.stringify({ decision: "Approved" })
    }), env)
  ));
  results.push(await runBench("POST /audit/append", (i) =>
    app.handle(new Request("https://w.local/audit/append", {
      method: "POST",
      headers: { ...authHeaders, "x-request-id": `b-aud-${i}`, "content-type": "application/json" },
      body: JSON.stringify({ targetId: `a-${i}` })
    }), env)
  ));

  const report = {
    environment: "local-node-v24-in-memory",
    note: "Measures local JS/WebCrypto CPU+execution time; live Cloudflare Worker CPU telemetry pending Cloudflare sign-in.",
    timestamp: new Date().toISOString(),
    iterationsPerEndpoint: ITERATIONS,
    results
  };

  mkdirSync("evidence/poc-01", { recursive: true });
  writeFileSync("evidence/poc-01/benchmark-results.json", JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main();
