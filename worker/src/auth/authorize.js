/**
 * Authoritative user and project membership authorization.
 * Never trusts role claims in tokens, headers, or request bodies (TR-TB-03).
 */

export const ORG_ROLES = new Set(["Super Admin", "Admin", "Member"]);
export const PROJECT_ROLES = new Set([
  "Project Manager",
  "Editor",
  "Writer",
  "Viewer"
]);

export class AuthorizationError extends Error {
  constructor(status, code, message) {
    super(message);
    this.name = "AuthorizationError";
    this.status = status;
    this.code = code;
  }
}

export async function loadActiveUser(store, uid) {
  const userDoc = await store.getDocument(`users/${uid}`);
  if (!userDoc.exists) {
    throw new AuthorizationError(403, "UNKNOWN_USER", "User account is not provisioned");
  }
  const user = userDoc.data;
  if (user.accountStatus !== "Active") {
    throw new AuthorizationError(
      403,
      "ACCOUNT_NOT_ACTIVE",
      `Account status '${user.accountStatus}' is not permitted`
    );
  }
  return { uid, ...user, _updateTime: userDoc.updateTime };
}

export async function loadProjectMembership(store, projectId, uid) {
  const memDoc = await store.getDocument(`projects/${projectId}/members/${uid}`);
  if (!memDoc.exists || memDoc.data.status !== "Active") {
    return null;
  }
  return { uid, projectId, ...memDoc.data, _updateTime: memDoc.updateTime };
}

export function isOrgAdmin(user) {
  return user.organizationRole === "Super Admin" || user.organizationRole === "Admin";
}

export function requireOrgRoles(user, allowedRoles) {
  if (!allowedRoles.includes(user.organizationRole)) {
    throw new AuthorizationError(403, "FORBIDDEN", "Insufficient organization role");
  }
}

export async function requireProjectMemberManage(store, user, projectId, targetUid) {
  if (user.uid === targetUid) {
    throw new AuthorizationError(403, "SELF_PRIVILEGE_CHANGE", "Caller cannot modify own privileges");
  }
  if (isOrgAdmin(user)) {
    return;
  }
  const membership = await loadProjectMembership(store, projectId, user.uid);
  if (!membership) {
    throw new AuthorizationError(403, "NOT_PROJECT_MEMBER", "Caller is not an active project member");
  }
  if (membership.projectRole === "Project Manager") {
    return;
  }
  if (membership.projectRole === "Editor" && membership.permissions?.["members.manage"] === true) {
    return;
  }
  throw new AuthorizationError(403, "FORBIDDEN", "Insufficient project permissions");
}
