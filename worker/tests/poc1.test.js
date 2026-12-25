import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../src/index.js";
import { InMemoryFirestoreStore } from "../src/services/memoryStore.js";
import { RateAndQuotaTracker } from "../src/utils/rateLimit.js";
import { uint8ArrayToBase64Url } from "../src/utils/crypto.js";

const PROJECT_ID = "blog-studio-test";
const textEncoder = new TextEncoder();

async function createTestKeyPair(kid = "key-1") {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256"
    },
    true,
    ["sign", "verify"]
  );
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  return { kid, privateKey: pair.privateKey, publicKey: pair.publicKey, jwk };
}

async function signJwt({ header, payload, privateKey }) {
  const h = uint8ArrayToBase64Url(textEncoder.encode(JSON.stringify(header)));
  const p = uint8ArrayToBase64Url(textEncoder.encode(JSON.stringify(payload)));
  const input = `${h}.${p}`;
  const sig = await crypto.subtle.sign(
    { name: "RSASSA-PKCS1-v1_5" },
    privateKey,
    textEncoder.encode(input)
  );
  return `${input}.${uint8ArrayToBase64Url(new Uint8Array(sig))}`;
}

function makeEnv() {
  return { FIREBASE_PROJECT_ID: PROJECT_ID };
}

function seedUsers(store) {
  store.docs.set("users/super-1", {
    data: {
      email: "super@example.com",
      organizationRole: "Super Admin",
      accountStatus: "Active",
      sessionEpoch: 1
    },
    updateTime: "v-seed-1"
  });
  store.docs.set("users/admin-1", {
    data: {
      email: "admin@example.com",
      organizationRole: "Admin",
      accountStatus: "Active",
      sessionEpoch: 1
    },
    updateTime: "v-seed-2"
  });
  store.docs.set("users/writer-1", {
    data: {
      email: "writer@example.com",
      organizationRole: "Member",
      accountStatus: "Active",
      sessionEpoch: 1
    },
    updateTime: "v-seed-3"
  });
  store.docs.set("users/suspended-1", {
    data: {
      email: "suspended@example.com",
      organizationRole: "Member",
      accountStatus: "Suspended",
      sessionEpoch: 2
    },
    updateTime: "v-seed-4"
  });
}

async function setupHarness({ injectFault = false, perMinuteLimit = 5000 } = {}) {
  const keyInfo = await createTestKeyPair("test-kid-1");
  const otherKey = await createTestKeyPair("other-kid");
  const store = new InMemoryFirestoreStore({ injectFaultAfterBusinessWrite: injectFault });
  seedUsers(store);

  const jwksProvider = {
    async getKey(kid) {
      if (kid === keyInfo.kid) return keyInfo.publicKey;
      const err = new Error("Unknown token signing key");
      err.status = 401;
      err.code = "UNKNOWN_KID";
      throw err;
    }
  };

  const rateTracker = new RateAndQuotaTracker({ perMinuteLimit, dailyLimit: 100000 });
  const app = createApp({
    storeFactory: () => store,
    jwksProvider,
    rateTracker
  });

  const now = Math.floor(Date.now() / 1000);
  const makeToken = (uid = "super-1", overrides = {}, headerOverrides = {}, key = keyInfo.privateKey) =>
    signJwt({
      header: { alg: "RS256", typ: "JWT", kid: keyInfo.kid, ...headerOverrides },
      payload: {
        iss: `https://securetoken.google.com/${PROJECT_ID}`,
        aud: PROJECT_ID,
        sub: uid,
        iat: now - 10,
        exp: now + 3600,
        auth_time: now - 10,
        ...overrides
      },
      privateKey: key
    });

  return { app, store, makeToken, otherKey, now };
}

test("PoC-1: /health preserves exact Phase 0 contract", async () => {
  const { app } = await setupHarness();
  const res = await app.handle(new Request("https://worker.local/health"), makeEnv());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    service: "blog-studio-api",
    status: "ok",
    phase: "phase-0",
    test: "health-check"
  });
});

test("PoC-1: 20 negative token and account-status cases are all rejected", async () => {
  const { app, makeToken, otherKey, now } = await setupHarness();

  const validSigToken = await makeToken("super-1");
  const parts = validSigToken.split(".");
  const tamperedPayload = uint8ArrayToBase64Url(
    textEncoder.encode(JSON.stringify({
      iss: `https://securetoken.google.com/${PROJECT_ID}`,
      aud: PROJECT_ID,
      sub: "admin-1",
      iat: now - 10,
      exp: now + 3600
    }))
  );

  const cases = [
    { name: "1. Missing Authorization header", headers: {} },
    { name: "2. Non-Bearer scheme", headers: { authorization: `Basic ${validSigToken}` } },
    { name: "3. Empty Bearer token", headers: { authorization: "Bearer " } },
    { name: "4. Malformed 2-part JWT", headers: { authorization: "Bearer aaa.bbb" } },
    { name: "5. Malformed 4-part JWT", headers: { authorization: "Bearer a.b.c.d" } },
    { name: "6. Invalid base64url header", headers: { authorization: "Bearer !!!.bbb.ccc" } },
    { name: "7. Invalid JSON payload", headers: { authorization: `Bearer ${parts[0]}.bm90LWpzb24.${parts[2]}` } },
    { name: "8. alg=none", headers: { authorization: `Bearer ${await makeToken("super-1", {}, { alg: "none" })}` } },
    { name: "9. alg=HS256", headers: { authorization: `Bearer ${await makeToken("super-1", {}, { alg: "HS256" })}` } },
    { name: "10. Missing kid", headers: { authorization: `Bearer ${await makeToken("super-1", {}, { kid: undefined })}` } },
    { name: "11. Unknown kid", headers: { authorization: `Bearer ${await makeToken("super-1", {}, { kid: "unknown-kid" })}` } },
    { name: "12. Wrong signing key", headers: { authorization: `Bearer ${await makeToken("super-1", {}, {}, otherKey.privateKey)}` } },
    { name: "13. Tampered payload", headers: { authorization: `Bearer ${parts[0]}.${tamperedPayload}.${parts[2]}` } },
    { name: "14. Expired token", headers: { authorization: `Bearer ${await makeToken("super-1", { iat: now - 7200, exp: now - 60 })}` } },
    { name: "15. Wrong issuer", headers: { authorization: `Bearer ${await makeToken("super-1", { iss: "https://securetoken.google.com/other-proj" })}` } },
    { name: "16. Wrong audience", headers: { authorization: `Bearer ${await makeToken("super-1", { aud: "other-proj" })}` } },
    { name: "17. Missing exp", headers: { authorization: `Bearer ${await makeToken("super-1", { exp: undefined })}` } },
    { name: "18. Future iat", headers: { authorization: `Bearer ${await makeToken("super-1", { iat: now + 300, exp: now + 3600 })}` } },
    { name: "19. Empty sub", headers: { authorization: `Bearer ${await makeToken("super-1", { sub: "" })}` } },
    { name: "20. Suspended user", headers: { authorization: `Bearer ${await makeToken("suspended-1")}` } },
    { name: "21. Unknown uid", headers: { authorization: `Bearer ${await makeToken("unknown-uid-999")}` } }
  ];

  for (const c of cases) {
    const res = await app.handle(
      new Request("https://worker.local/auth/verify", { method: "POST", headers: c.headers }),
      makeEnv()
    );
    assert.ok(res.status === 401 || res.status === 403, `${c.name} expected 401/403, got ${res.status}`);
  }
});

test("PoC-1: RBAC ignores forged roles and blocks self-escalation", async () => {
  const { app, makeToken } = await setupHarness();
  const writerToken = await makeToken("writer-1", { role: "Super Admin" });

  // Forged role in body/headers cannot create user.
  const createRes = await app.handle(
    new Request("https://worker.local/users", {
      method: "POST",
      headers: {
        authorization: `Bearer ${writerToken}`,
        "x-user-role": "Super Admin",
        "x-request-id": "req-forged-1",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        uid: "new-u",
        email: "new@example.com",
        organizationRole: "Admin",
        callerRole: "Super Admin"
      })
    }),
    makeEnv()
  );
  assert.equal(createRes.status, 403);

  // Admin cannot suspend self.
  const adminToken = await makeToken("admin-1");
  const selfSuspend = await app.handle(
    new Request("https://worker.local/users/admin-1/status", {
      method: "POST",
      headers: {
        authorization: `Bearer ${adminToken}`,
        "x-request-id": "req-self-susp",
        "content-type": "application/json"
      },
      body: JSON.stringify({ accountStatus: "Suspended" })
    }),
    makeEnv()
  );
  assert.equal(selfSuspend.status, 403);
});

test("PoC-1: 50 concurrent audit appends produce gapless, forkless hash chain", async () => {
  const { app, makeToken } = await setupHarness();
  const superToken = await makeToken("super-1");

  const requests = Array.from({ length: 50 }, (_, i) =>
    app.handle(
      new Request("https://worker.local/audit/append", {
        method: "POST",
        headers: {
          authorization: `Bearer ${superToken}`,
          "x-request-id": `concurrent-req-${i + 1}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ eventType: "AUDIT_CONCURRENCY_TEST", targetId: `item-${i + 1}` })
      }),
      makeEnv()
    )
  );

  const responses = await Promise.all(requests);
  for (const res of responses) {
    assert.equal(res.status, 200);
  }

  const verifyRes = await app.handle(
    new Request("https://worker.local/audit/verify", {
      headers: { authorization: `Bearer ${superToken}` }
    }),
    makeEnv()
  );
  assert.equal(verifyRes.status, 200);
  const report = await verifyRes.json();
  assert.equal(report.valid, true);
  assert.equal(report.headSequence, 50);
  assert.equal(report.checkedCount, 50);
});

test("PoC-1: tamper detection catches modified audit event", async () => {
  const { app, store, makeToken } = await setupHarness();
  const superToken = await makeToken("super-1");

  for (let i = 1; i <= 5; i += 1) {
    const r = await app.handle(
      new Request("https://worker.local/audit/append", {
        method: "POST",
        headers: {
          authorization: `Bearer ${superToken}`,
          "x-request-id": `tamper-req-${i}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({ targetId: `t-${i}` })
      }),
      makeEnv()
    );
    assert.equal(r.status, 200);
  }

  // Tamper with event 3 directly in store.
  const ev3 = store.docs.get("auditLogs/3");
  ev3.data.targetId = "tampered-target";

  const verifyRes = await app.handle(
    new Request("https://worker.local/audit/verify", {
      headers: { authorization: `Bearer ${superToken}` }
    }),
    makeEnv()
  );
  assert.equal(verifyRes.status, 409);
  const report = await verifyRes.json();
  assert.equal(report.valid, false);
  assert.equal(report.brokenAt, 3);
});

test("PoC-1: fault injection between business write and audit write leaves zero partial state", async () => {
  const { app, store, makeToken } = await setupHarness({ injectFault: true });
  const superToken = await makeToken("super-1");

  const res = await app.handle(
    new Request("https://worker.local/users", {
      method: "POST",
      headers: {
        authorization: `Bearer ${superToken}`,
        "x-request-id": "req-fault-1",
        "content-type": "application/json"
      },
      body: JSON.stringify({
        uid: "fault-user",
        email: "fault@example.com",
        organizationRole: "Member"
      })
    }),
    makeEnv()
  );

  assert.equal(res.status, 500);
  assert.equal((await store.getDocument("users/fault-user")).exists, false);
  assert.equal((await store.getDocument("auditHead/main")).exists, false);
  assert.equal((await store.getDocument("idempotency/req-fault-1")).exists, false);
});

test("PoC-1: repeating same requestId 5 times creates exactly 1 business change and 1 audit event", async () => {
  const { app, store, makeToken } = await setupHarness();
  const superToken = await makeToken("super-1");

  for (let i = 0; i < 5; i += 1) {
    const res = await app.handle(
      new Request("https://worker.local/users", {
        method: "POST",
        headers: {
          authorization: `Bearer ${superToken}`,
          "x-request-id": "req-idempotent-1",
          "content-type": "application/json"
        },
        body: JSON.stringify({
          uid: "idem-user",
          email: "idem@example.com",
          organizationRole: "Member"
        })
      }),
      makeEnv()
    );
    assert.equal(res.status, i === 0 ? 201 : 200);
    const body = await res.json();
    assert.equal(body.replayed, i > 0);
  }

  assert.equal((await store.getDocument("users/idem-user")).exists, true);
  assert.equal((await store.getDocument("auditHead/main")).data.sequence, 1);
});

test("PoC-1: cross-project isolation, Editor perms, status/member idempotency, and authAdmin hooks", async () => {
  const authCalls = [];
  const keyInfo = await createTestKeyPair("k-iso");
  const store = new InMemoryFirestoreStore();
  seedUsers(store);
  store.docs.set("users/pm-a", {
    data: { email: "pma@example.com", organizationRole: "Member", accountStatus: "Active", sessionEpoch: 1 },
    updateTime: "v-pma"
  });
  store.docs.set("projects/proj-a/members/pm-a", {
    data: { projectRole: "Project Manager", perms: {}, status: "Active", memberEpoch: 1 },
    updateTime: "v-m1"
  });
  store.docs.set("projects/proj-b/members/writer-1", {
    data: { projectRole: "Editor", perms: {}, status: "Active", memberEpoch: 1 },
    updateTime: "v-m2"
  });

  const app = createApp({
    storeFactory: () => store,
    authAdminFactory: () => ({
      async createUser(u) { authCalls.push({ op: "createUser", ...u }); },
      async setUserDisabled(u) { authCalls.push({ op: "setUserDisabled", ...u }); }
    }),
    jwksProvider: { async getKey() { return keyInfo.publicKey; } },
    rateTracker: new RateAndQuotaTracker({ perMinuteLimit: 5000 })
  });

  const now = Math.floor(Date.now() / 1000);
  const signFor = (uid) => signJwt({
    header: { alg: "RS256", typ: "JWT", kid: "k-iso" },
    payload: { iss: `https://securetoken.google.com/${PROJECT_ID}`, aud: PROJECT_ID, sub: uid, iat: now - 10, exp: now + 3600 },
    privateKey: keyInfo.privateKey
  });

  const pmAToken = await signFor("pm-a");
  const writerToken = await signFor("writer-1");
  const superToken = await signFor("super-1");

  // Cross-project: PM of proj-a cannot manage members in proj-b
  const crossProj = await app.handle(
    new Request("https://worker.local/projects/proj-b/members/admin-1", {
      method: "PUT",
      headers: { authorization: `Bearer ${pmAToken}`, "x-request-id": "cp-1", "content-type": "application/json" },
      body: JSON.stringify({ projectRole: "Viewer" })
    }),
    makeEnv()
  );
  assert.equal(crossProj.status, 403);

  // Editor without members.manage in proj-b cannot manage members
  const noPerm = await app.handle(
    new Request("https://worker.local/projects/proj-b/members/pm-a", {
      method: "PUT",
      headers: { authorization: `Bearer ${writerToken}`, "x-request-id": "np-1", "content-type": "application/json" },
      body: JSON.stringify({ projectRole: "Viewer" })
    }),
    makeEnv()
  );
  assert.equal(noPerm.status, 403);

  // PM of proj-a can add member in proj-a, and replay returns 200 replayed:true
  for (let i = 0; i < 2; i += 1) {
    const okMem = await app.handle(
      new Request("https://worker.local/projects/proj-a/members/writer-1", {
        method: "PUT",
        headers: { authorization: `Bearer ${pmAToken}`, "x-request-id": "mem-idem-1", "content-type": "application/json" },
        body: JSON.stringify({ projectRole: "Editor", perms: { "members.manage": true } })
      }),
      makeEnv()
    );
    assert.equal(okMem.status, 200);
    const body = await okMem.json();
    assert.equal(body.replayed, i > 0);
  }

  // authAdmin createUser + suspend + reactivate + idempotency replay
  const cRes = await app.handle(
    new Request("https://worker.local/users", {
      method: "POST",
      headers: { authorization: `Bearer ${superToken}`, "x-request-id": "u-auth-1", "content-type": "application/json" },
      body: JSON.stringify({ uid: "u-new", email: "unew@example.com", organizationRole: "Member" })
    }),
    makeEnv()
  );
  assert.equal(cRes.status, 201);

  for (let i = 0; i < 2; i += 1) {
    const sRes = await app.handle(
      new Request("https://worker.local/users/u-new/status", {
        method: "POST",
        headers: { authorization: `Bearer ${superToken}`, "x-request-id": "s-idem-1", "content-type": "application/json" },
        body: JSON.stringify({ accountStatus: "Suspended" })
      }),
      makeEnv()
    );
    assert.equal(sRes.status, 200);
    assert.equal((await sRes.json()).replayed, i > 0);
  }

  const rRes = await app.handle(
    new Request("https://worker.local/users/u-new/status", {
      method: "POST",
      headers: { authorization: `Bearer ${superToken}`, "x-request-id": "s-react-1", "content-type": "application/json" },
      body: JSON.stringify({ accountStatus: "Active" })
    }),
    makeEnv()
  );
  assert.equal(rRes.status, 200);
  assert.equal(authCalls.length, 3);
  assert.equal(authCalls[0].op, "createUser");
  assert.deepEqual(authCalls[1], { op: "setUserDisabled", uid: "u-new", disabled: true });
  assert.deepEqual(authCalls[2], { op: "setUserDisabled", uid: "u-new", disabled: false });
});

test("PoC-1: rate limiter (429) and quota warnings (70%, 85%, 95%) work as specified", async () => {
  const { app, makeToken } = await setupHarness({ perMinuteLimit: 5 });
  const superToken = await makeToken("super-1");

  const q70 = await (await app.handle(
    new Request("https://worker.local/health/quota?simulateCount=70000", {
      headers: { authorization: `Bearer ${superToken}` }
    }),
    makeEnv()
  )).json();
  assert.deepEqual(q70.warnings, ["WARNING_70_PERCENT"]);

  const q85 = await (await app.handle(
    new Request("https://worker.local/health/quota?simulateCount=85000", {
      headers: { authorization: `Bearer ${superToken}` }
    }),
    makeEnv()
  )).json();
  assert.deepEqual(q85.warnings, ["WARNING_70_PERCENT", "WARNING_85_PERCENT"]);

  const q95 = await (await app.handle(
    new Request("https://worker.local/health/quota?simulateCount=95000", {
      headers: { authorization: `Bearer ${superToken}` }
    }),
    makeEnv()
  )).json();
  assert.deepEqual(q95.warnings, ["WARNING_70_PERCENT", "WARNING_85_PERCENT", "CRITICAL_95_PERCENT"]);

  // Exceed 5 req/min IP limit.
  let got429 = false;
  for (let i = 0; i < 6; i += 1) {
    const r = await app.handle(
      new Request("https://worker.local/auth/verify", {
        method: "POST",
        headers: { authorization: `Bearer ${superToken}` }
      }),
      makeEnv()
    );
    if (r.status === 429) got429 = true;
  }
  assert.equal(got429, true);
});
