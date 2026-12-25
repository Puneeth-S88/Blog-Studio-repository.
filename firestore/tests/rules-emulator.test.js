import test from "node:test";
import assert from "node:assert/strict";

const EMU_HOST = process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8080";
const PROJECT_ID = "blog-studio-emulator";
const BASE = `http://${EMU_HOST}/v1/projects/${PROJECT_ID}/databases/(default)/documents`;

function makeEmulatorJwt(uid) {
  const h = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
  const p = Buffer.from(JSON.stringify({
    iss: `https://securetoken.google.com/${PROJECT_ID}`,
    aud: PROJECT_ID,
    user_id: uid,
    sub: uid,
    iat: 1700000000,
    exp: 1900000000
  })).toString("base64url");
  return `${h}.${p}.`;
}

async function seedDoc(path, fields) {
  const res = await fetch(`${BASE}/${path}`, {
    method: "PATCH",
    headers: { authorization: "Bearer owner", "content-type": "application/json" },
    body: JSON.stringify({ fields })
  });
  assert.equal(res.status, 200, `Seed ${path} failed: ${await res.text()}`);
}

async function clientGet(path, uid = null) {
  const headers = uid ? { authorization: `Bearer ${makeEmulatorJwt(uid)}` } : {};
  return fetch(`${BASE}/${path}`, { headers });
}

async function clientPatch(path, fields, uid = null) {
  const headers = { "content-type": "application/json" };
  if (uid) headers.authorization = `Bearer ${makeEmulatorJwt(uid)}`;
  return fetch(`${BASE}/${path}`, {
    method: "PATCH",
    headers,
    body: JSON.stringify({ fields })
  });
}

test("PoC-4 Emulator: server-managed collections deny all direct client writes and unauthorized reads", async () => {
  await seedDoc("users/super-1", {
    uid: { stringValue: "super-1" },
    organizationRole: { stringValue: "Super Admin" },
    accountStatus: { stringValue: "Active" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  });
  await seedDoc("users/writer-1", {
    uid: { stringValue: "writer-1" },
    organizationRole: { stringValue: "Member" },
    accountStatus: { stringValue: "Active" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  });
  await seedDoc("projects/proj-a", {
    projectId: { stringValue: "proj-a" },
    name: { stringValue: "Project A" },
    status: { stringValue: "Active" },
    createdBy: { stringValue: "super-1" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  });
  await seedDoc("projects/proj-a/members/writer-1", {
    uid: { stringValue: "writer-1" },
    projectId: { stringValue: "proj-a" },
    projectRole: { stringValue: "Writer" },
    status: { stringValue: "Active" },
    addedAt: { timestampValue: "2026-12-25T00:00:00Z" },
    addedBy: { stringValue: "super-1" }
  });
  await seedDoc("projects/proj-a/members/viewer-1", {
    uid: { stringValue: "viewer-1" },
    projectId: { stringValue: "proj-a" },
    projectRole: { stringValue: "Viewer" },
    status: { stringValue: "Active" },
    addedAt: { timestampValue: "2026-12-25T00:00:00Z" },
    addedBy: { stringValue: "super-1" }
  });
  await seedDoc("users/viewer-1", {
    uid: { stringValue: "viewer-1" },
    organizationRole: { stringValue: "Member" },
    accountStatus: { stringValue: "Active" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  });
  await seedDoc("auditLogs/1", {
    sequence: { integerValue: "1" },
    eventType: { stringValue: "USER_CREATED" }
  });
  await seedDoc("auditHead/main", {
    sequence: { integerValue: "1" },
    hash: { stringValue: "0".repeat(64) }
  });
  await seedDoc("idempotency/req-1", {
    requestId: { stringValue: "req-1" }
  });

  // 1. Unauthenticated access denied
  assert.equal((await clientGet("users/writer-1")).status, 403);
  assert.equal((await clientGet("projects/proj-a")).status, 403);

  // 2. Writer cannot modify own role/status, membership, auditLogs, auditHead, or idempotency
  assert.equal((await clientPatch("users/writer-1", { organizationRole: { stringValue: "Super Admin" } }, "writer-1")).status, 403);
  assert.equal((await clientPatch("projects/proj-a/members/writer-1", { projectRole: { stringValue: "Project Manager" } }, "writer-1")).status, 403);
  assert.equal((await clientPatch("auditLogs/2", { sequence: { integerValue: "2" } }, "writer-1")).status, 403);
  assert.equal((await clientPatch("auditHead/main", { sequence: { integerValue: "2" } }, "writer-1")).status, 403);
  assert.equal((await clientPatch("idempotency/req-2", { requestId: { stringValue: "req-2" } }, "writer-1")).status, 403);

  // 3. Writer cannot read auditLogs; Super Admin can read auditLogs, but cannot write auditLogs directly
  assert.equal((await clientGet("auditLogs/1", "writer-1")).status, 403);
  assert.equal((await clientGet("auditLogs/1", "super-1")).status, 200);
  assert.equal((await clientPatch("auditLogs/2", { sequence: { integerValue: "2" } }, "super-1")).status, 403);

  // 4. Viewer can read project, cannot create article
  assert.equal((await clientGet("projects/proj-a", "viewer-1")).status, 200);
  assert.equal((await clientPatch("projects/proj-a/articles/art-v", {
    projectId: { stringValue: "proj-a" },
    title: { stringValue: "Viewer Attempt" },
    status: { stringValue: "Draft" },
    compressedContent: { stringValue: "abc" },
    createdBy: { stringValue: "viewer-1" },
    updatedBy: { stringValue: "viewer-1" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  }, "viewer-1")).status, 403);

  // 5. Writer can create Draft article, cannot create Approved article directly
  assert.equal((await clientPatch("projects/proj-a/articles/art-1", {
    projectId: { stringValue: "proj-a" },
    title: { stringValue: "Valid Draft" },
    status: { stringValue: "Draft" },
    compressedContent: { stringValue: "compressed-payload" },
    createdBy: { stringValue: "writer-1" },
    updatedBy: { stringValue: "writer-1" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  }, "writer-1")).status, 200);

  assert.equal((await clientPatch("projects/proj-a/articles/art-2", {
    projectId: { stringValue: "proj-a" },
    title: { stringValue: "Bypass Approval" },
    status: { stringValue: "Approved" },
    compressedContent: { stringValue: "compressed-payload" },
    createdBy: { stringValue: "writer-1" },
    updatedBy: { stringValue: "writer-1" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  }, "writer-1")).status, 403);

  // 6. 700 KiB accepted, 701 KiB rejected in Firestore Emulator
  const ok700k = "a".repeat(700 * 1024);
  const bad701k = "a".repeat(701 * 1024);
  assert.equal((await clientPatch("projects/proj-a/articles/art-700k", {
    projectId: { stringValue: "proj-a" },
    title: { stringValue: "700 KiB Valid" },
    status: { stringValue: "Draft" },
    compressedContent: { stringValue: ok700k },
    createdBy: { stringValue: "writer-1" },
    updatedBy: { stringValue: "writer-1" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  }, "writer-1")).status, 200);

  assert.equal((await clientPatch("projects/proj-a/articles/art-701k", {
    projectId: { stringValue: "proj-a" },
    title: { stringValue: "701 KiB Invalid" },
    status: { stringValue: "Draft" },
    compressedContent: { stringValue: bad701k },
    createdBy: { stringValue: "writer-1" },
    updatedBy: { stringValue: "writer-1" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  }, "writer-1")).status, 403);

  // 7. Immutable revisions: create allowed, update denied
  assert.equal((await clientPatch("projects/proj-a/articles/art-1/revisions/rev-1", {
    articleId: { stringValue: "art-1" },
    projectId: { stringValue: "proj-a" },
    compressedContent: { stringValue: "rev-1-payload" },
    createdBy: { stringValue: "writer-1" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" }
  }, "writer-1")).status, 200);

  assert.equal((await clientPatch("projects/proj-a/articles/art-1/revisions/rev-1", {
    articleId: { stringValue: "art-1" },
    projectId: { stringValue: "proj-a" },
    compressedContent: { stringValue: "tampered-rev" },
    createdBy: { stringValue: "writer-1" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" }
  }, "writer-1")).status, 403);

  // 8. Suspended user denied all reads and writes
  await seedDoc("users/susp-1", {
    uid: { stringValue: "susp-1" },
    organizationRole: { stringValue: "Member" },
    accountStatus: { stringValue: "Suspended" },
    createdAt: { timestampValue: "2026-12-25T00:00:00Z" },
    updatedAt: { timestampValue: "2026-12-25T00:00:00Z" }
  });
  await seedDoc("projects/proj-a/members/susp-1", {
    uid: { stringValue: "susp-1" },
    projectId: { stringValue: "proj-a" },
    projectRole: { stringValue: "Editor" },
    status: { stringValue: "Active" },
    addedAt: { timestampValue: "2026-12-25T00:00:00Z" },
    addedBy: { stringValue: "super-1" }
  });
  assert.equal((await clientGet("projects/proj-a", "susp-1")).status, 403);
});
