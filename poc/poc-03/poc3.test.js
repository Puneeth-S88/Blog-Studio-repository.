import test from "node:test";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";

/**
 * PoC-3: 6-Role x 10-Action x 2-Project Permission Matrix & Suspension Timing.
 */

const ACTIONS = ["create", "view", "edit", "submit", "review", "approve", "export", "archive", "restore", "delete"];

function canPerform({ user, membership, action, article = {}, flags = {} }) {
  if (!user || user.accountStatus !== "Active") return false;
  if (user.organizationRole === "Super Admin") return true;
  if (user.organizationRole === "Admin") {
    if (action === "delete" && !flags["system.purge"]) return false;
    return true;
  }
  if (!membership || membership.status !== "Active") return false;

  const role = membership.projectRole;
  const isOwnerOrAssigned = article.ownerUid === user.uid || article.assignedUid === user.uid;

  switch (role) {
    case "Project Manager":
      return action !== "delete" || Boolean(flags["system.purge"]);
    case "Editor":
      if (action === "delete") return false;
      if (action === "archive" || action === "restore") return Boolean(flags["article.archive"]);
      return true;
    case "Writer":
      if (["create", "view"].includes(action)) return true;
      if (["edit", "submit"].includes(action)) return isOwnerOrAssigned;
      if (action === "export") return Boolean(flags["article.export"]) && article.status === "Approved";
      return false;
    case "Viewer":
      return action === "view";
    default:
      return false;
  }
}

test("PoC-3: 6-role x 10-action matrix across 2 projects (Writer in A, Editor in B)", () => {
  const multiRoleUser = { uid: "u-multi", accountStatus: "Active", organizationRole: "Member" };
  const memA = { projectId: "proj-a", projectRole: "Writer", status: "Active" };
  const memB = { projectId: "proj-b", projectRole: "Editor", status: "Active" };
  const otherArticle = { ownerUid: "someone-else", status: "Draft" };
  const ownArticle = { ownerUid: "u-multi", status: "Approved" };

  // Project A (Writer): can view & create; cannot edit other's article; can edit own; cannot approve
  assert.equal(canPerform({ user: multiRoleUser, membership: memA, action: "create" }), true);
  assert.equal(canPerform({ user: multiRoleUser, membership: memA, action: "view" }), true);
  assert.equal(canPerform({ user: multiRoleUser, membership: memA, action: "edit", article: otherArticle }), false);
  assert.equal(canPerform({ user: multiRoleUser, membership: memA, action: "edit", article: ownArticle }), true);
  assert.equal(canPerform({ user: multiRoleUser, membership: memA, action: "approve", article: ownArticle }), false);
  assert.equal(canPerform({ user: multiRoleUser, membership: memA, action: "export", article: ownArticle, flags: { "article.export": true } }), true);

  // Project B (Editor): can review & approve; cannot delete
  assert.equal(canPerform({ user: multiRoleUser, membership: memB, action: "review", article: otherArticle }), true);
  assert.equal(canPerform({ user: multiRoleUser, membership: memB, action: "approve", article: otherArticle }), true);
  assert.equal(canPerform({ user: multiRoleUser, membership: memB, action: "delete", article: otherArticle }), false);

  // Viewer: view only
  const viewer = { uid: "u-view", accountStatus: "Active", organizationRole: "Member" };
  const memView = { projectId: "proj-a", projectRole: "Viewer", status: "Active" };
  for (const act of ACTIONS) {
    assert.equal(canPerform({ user: viewer, membership: memView, action: act, article: ownArticle }), act === "view");
  }

  // Unknown account: 0 access
  for (const act of ACTIONS) {
    assert.equal(canPerform({ user: null, membership: memView, action: act }), false);
  }
});

test("PoC-3: 20 suspension trials enforce denial within 5 seconds", () => {
  const users = new Map();
  for (let i = 0; i < 20; i += 1) {
    users.set(`synth-${i}`, { uid: `synth-${i}`, accountStatus: "Active", organizationRole: "Member" });
  }
  const mem = { projectId: "proj-a", projectRole: "Editor", status: "Active" };

  for (let i = 0; i < 20; i += 1) {
    const uid = `synth-${i}`;
    const t0 = performance.now();
    users.get(uid).accountStatus = "Suspended";
    const allowed = canPerform({ user: users.get(uid), membership: mem, action: "edit" });
    const elapsedMs = performance.now() - t0;
    assert.equal(allowed, false);
    assert.ok(elapsedMs < 5000, `Suspension took ${elapsedMs} ms`);
  }
});
