import { JwksProvider, verifyFirebaseIdToken } from "./auth/firebaseJwt.js";
import {
  AuthorizationError,
  isOrgAdmin,
  loadActiveUser,
  ORG_ROLES,
  PROJECT_ROLES,
  requireOrgRoles,
  requireProjectMemberManage
} from "./auth/authorize.js";
import { commitWithAudit, getIdempotentResult, verifyAuditChain } from "./audit/auditChain.js";
import { FirebaseAuthRestAdapter } from "./services/firebaseAuthRest.js";
import { FirestoreRestStore, GoogleServiceAccountAuth } from "./services/firestoreRest.js";
import { RateAndQuotaTracker } from "./utils/rateLimit.js";

const DEFAULT_JWKS_PROVIDER = new JwksProvider();
const DEFAULT_RATE_TRACKER = new RateAndQuotaTracker();

function jsonError(status, code, message, extra = {}) {
  return Response.json({ error: { code, message, ...extra } }, { status });
}

function getBearerToken(request) {
  const auth = request.headers.get("authorization") || "";
  if (!auth.startsWith("Bearer ")) {
    return null;
  }
  return auth.slice(7).trim();
}

async function readJsonBody(request) {
  try {
    return await request.json();
  } catch {
    return null;
  }
}

export function createApp({
  storeFactory = null,
  authAdminFactory = null,
  jwksProvider = DEFAULT_JWKS_PROVIDER,
  rateTracker = DEFAULT_RATE_TRACKER,
  nowSec = () => Math.floor(Date.now() / 1000)
} = {}) {
  function resolveServices(env) {
    if (storeFactory) {
      return {
        store: storeFactory(env),
        authAdmin: authAdminFactory ? authAdminFactory(env) : null
      };
    }
    if (!env?.FIREBASE_PROJECT_ID || !env?.FIREBASE_SERVICE_ACCOUNT_JSON) {
      throw new Error("Backend store is not configured");
    }
    const auth = new GoogleServiceAccountAuth(env.FIREBASE_SERVICE_ACCOUNT_JSON);
    return {
      store: new FirestoreRestStore({ projectId: env.FIREBASE_PROJECT_ID, auth }),
      authAdmin: authAdminFactory
        ? authAdminFactory(env)
        : new FirebaseAuthRestAdapter({ projectId: env.FIREBASE_PROJECT_ID, auth })
    };
  }

  return {
    async handle(request, env = {}) {
      const url = new URL(request.url);
      const path = url.pathname;
      const method = request.method.toUpperCase();

      // Preserve existing Phase 0 health-check endpoint exactly.
      if (method === "GET" && path === "/health") {
        return Response.json({
          service: "blog-studio-api",
          status: "ok",
          phase: "phase-0",
          test: "health-check"
        });
      }

      rateTracker.recordDailyRequest();

      const clientIp = request.headers.get("cf-connecting-ip") || "local";
      const preAuthRate = rateTracker.checkRateLimit(`ip:${clientIp}`);
      if (!preAuthRate.allowed) {
        return jsonError(429, "RATE_LIMITED", "Too many requests", {
          retryAfterSec: preAuthRate.retryAfterSec
        });
      }

      // All endpoints beyond /health require a valid Firebase ID token + Active user.
      const token = getBearerToken(request);
      let claims;
      try {
        claims = await verifyFirebaseIdToken(token, {
          projectId: env.FIREBASE_PROJECT_ID,
          jwksProvider,
          nowSec
        });
      } catch (err) {
        return jsonError(err.status || 401, err.code || "UNAUTHORIZED", err.message);
      }

      const userRate = rateTracker.checkRateLimit(`uid:${claims.uid}`);
      if (!userRate.allowed) {
        return jsonError(429, "RATE_LIMITED", "User rate limit exceeded", {
          retryAfterSec: userRate.retryAfterSec
        });
      }

      let store;
      let authAdmin;
      try {
        ({ store, authAdmin } = resolveServices(env));
      } catch {
        return jsonError(503, "BACKEND_UNCONFIGURED", "Trusted backend is not configured");
      }

      let actor;
      try {
        actor = await loadActiveUser(store, claims.uid);
      } catch (err) {
        return jsonError(err.status || 403, err.code || "FORBIDDEN", err.message);
      }

      const requestId = request.headers.get("x-request-id") || "";

      try {
        if (method === "POST" && path === "/auth/verify") {
          return Response.json({
            verified: true,
            uid: actor.uid,
            organizationRole: actor.organizationRole,
            accountStatus: actor.accountStatus
          });
        }

        if (method === "GET" && path === "/health/quota") {
          requireOrgRoles(actor, ["Super Admin", "Admin"]);
          const override = url.searchParams.get("simulateCount");
          const count = override !== null ? Number(override) : null;
          return Response.json(rateTracker.getQuotaStatus(Number.isFinite(count) ? count : null));
        }

        if (method === "POST" && path === "/users") {
          requireOrgRoles(actor, ["Super Admin", "Admin"]);
          const body = await readJsonBody(request);
          if (!body?.uid || !body?.email || !ORG_ROLES.has(body.organizationRole)) {
            return jsonError(400, "INVALID_INPUT", "uid, email, and valid organizationRole required");
          }
          if (body.organizationRole === "Super Admin" && actor.organizationRole !== "Super Admin") {
            return jsonError(403, "FORBIDDEN", "Only Super Admin can create Super Admin");
          }

          const replayed = await getIdempotentResult(store, requestId);
          if (replayed) {
            return Response.json(replayed, { status: 200 });
          }

          const userPath = `users/${body.uid}`;
          const existing = await store.getDocument(userPath);
          if (existing.exists) {
            return jsonError(409, "USER_EXISTS", "User already exists");
          }

          const newUser = {
            email: body.email,
            displayName: body.displayName || "",
            organizationRole: body.organizationRole,
            accountStatus: "Invited",
            sessionEpoch: 1,
            createdAt: new Date().toISOString(),
            createdBy: actor.uid
          };

          if (authAdmin) {
            await authAdmin.createUser({
              uid: body.uid,
              email: body.email,
              displayName: body.displayName
            });
          }

          const result = await commitWithAudit(store, {
            requestId,
            actorUid: actor.uid,
            actorRole: actor.organizationRole,
            eventType: "USER_CREATED",
            targetType: "user",
            targetId: body.uid,
            before: null,
            after: { organizationRole: newUser.organizationRole, accountStatus: newUser.accountStatus },
            businessWrites: [{ path: userPath, type: "set", data: newUser, precondition: { exists: false } }],
            responsePayload: { uid: body.uid, accountStatus: "Invited", organizationRole: newUser.organizationRole }
          });

          return Response.json(result, { status: result.replayed ? 200 : 201 });
        }

        const userStatusMatch = path.match(/^\/users\/([^/]+)\/status$/);
        if (method === "POST" && userStatusMatch) {
          requireOrgRoles(actor, ["Super Admin", "Admin"]);
          const replayed = await getIdempotentResult(store, requestId);
          if (replayed) {
            return Response.json(replayed, { status: 200 });
          }
          const targetUid = userStatusMatch[1];
          const body = await readJsonBody(request);
          const nextStatus = body?.accountStatus;
          const eventMap = {
            Active: "USER_ACTIVATED",
            Suspended: "USER_SUSPENDED",
            Removed: "USER_REMOVED"
          };
          if (!eventMap[nextStatus]) {
            return jsonError(400, "INVALID_STATUS", "Unsupported accountStatus");
          }
          if (targetUid === actor.uid && (nextStatus === "Suspended" || nextStatus === "Removed")) {
            return jsonError(403, "SELF_ACTION_FORBIDDEN", "Cannot suspend or remove self");
          }

          const targetPath = `users/${targetUid}`;
          const targetDoc = await store.getDocument(targetPath);
          if (!targetDoc.exists) {
            return jsonError(404, "USER_NOT_FOUND", "Target user not found");
          }

          const before = {
            accountStatus: targetDoc.data.accountStatus,
            sessionEpoch: targetDoc.data.sessionEpoch || 1
          };
          const bumpEpoch = nextStatus === "Suspended" || nextStatus === "Removed";
          const updated = {
            ...targetDoc.data,
            accountStatus: nextStatus,
            sessionEpoch: bumpEpoch ? before.sessionEpoch + 1 : before.sessionEpoch,
            updatedAt: new Date().toISOString()
          };

          if (authAdmin) {
            await authAdmin.setUserDisabled({
              uid: targetUid,
              disabled: nextStatus === "Suspended" || nextStatus === "Removed"
            });
          }

          const result = await commitWithAudit(store, {
            requestId,
            actorUid: actor.uid,
            actorRole: actor.organizationRole,
            eventType: eventMap[nextStatus],
            targetType: "user",
            targetId: targetUid,
            before,
            after: { accountStatus: updated.accountStatus, sessionEpoch: updated.sessionEpoch },
            businessWrites: [
              {
                path: targetPath,
                type: "set",
                data: updated,
                precondition: { updateTime: targetDoc.updateTime }
              }
            ],
            responsePayload: { uid: targetUid, accountStatus: updated.accountStatus, sessionEpoch: updated.sessionEpoch }
          });

          return Response.json(result);
        }

        const memberMatch = path.match(/^\/projects\/([^/]+)\/members\/([^/]+)$/);
        if (method === "PUT" && memberMatch) {
          const [, projectId, targetUid] = memberMatch;
          await requireProjectMemberManage(store, actor, projectId, targetUid);
          const replayed = await getIdempotentResult(store, requestId);
          if (replayed) {
            return Response.json(replayed, { status: 200 });
          }
          const body = await readJsonBody(request);
          if (!PROJECT_ROLES.has(body?.projectRole)) {
            return jsonError(400, "INVALID_ROLE", "Valid projectRole is required");
          }

          const memberPath = `projects/${projectId}/members/${targetUid}`;
          const existing = await store.getDocument(memberPath);
          const eventType = existing.exists ? "MEMBER_ROLE_CHANGED" : "MEMBER_ADDED";
          const nextDoc = {
            projectRole: body.projectRole,
            perms: body.perms && typeof body.perms === "object" ? body.perms : {},
            status: "Active",
            memberEpoch: (existing.data?.memberEpoch || 0) + 1,
            updatedAt: new Date().toISOString(),
            updatedBy: actor.uid
          };

          const result = await commitWithAudit(store, {
            requestId,
            actorUid: actor.uid,
            actorRole: actor.organizationRole,
            eventType,
            targetType: "membership",
            targetId: `${projectId}:${targetUid}`,
            before: existing.exists ? { projectRole: existing.data.projectRole } : null,
            after: { projectRole: nextDoc.projectRole },
            businessWrites: [
              {
                path: memberPath,
                type: "set",
                data: nextDoc,
                precondition: existing.exists ? { updateTime: existing.updateTime } : { exists: false }
              }
            ],
            responsePayload: { projectId, uid: targetUid, projectRole: nextDoc.projectRole }
          });

          return Response.json(result);
        }

        const reviewMatch = path.match(/^\/reviews\/([^/]+)\/decision$/);
        if (method === "POST" && reviewMatch) {
          const reviewId = reviewMatch[1];
          const body = await readJsonBody(request);
          if (!["Approved", "Changes Requested"].includes(body?.decision)) {
            return jsonError(400, "INVALID_DECISION", "Decision must be Approved or Changes Requested");
          }
          if (!isOrgAdmin(actor)) {
            const projectId = body?.projectId;
            if (!projectId) {
              return jsonError(400, "MISSING_PROJECT", "projectId is required");
            }
            const mem = await store.getDocument(`projects/${projectId}/members/${actor.uid}`);
            if (
              !mem.exists ||
              mem.data.status !== "Active" ||
              !["Project Manager", "Editor"].includes(mem.data.projectRole)
            ) {
              return jsonError(403, "FORBIDDEN", "Caller is not permitted to record review decisions");
            }
          }

          const reviewPath = `reviews/${reviewId}`;
          const decisionDoc = {
            reviewId,
            decision: body.decision,
            reviewerUid: actor.uid,
            decidedAt: new Date().toISOString()
          };

          const result = await commitWithAudit(store, {
            requestId,
            actorUid: actor.uid,
            actorRole: actor.organizationRole,
            eventType: body.decision === "Approved" ? "REVIEW_APPROVED" : "REVIEW_CHANGES_REQUESTED",
            targetType: "review",
            targetId: reviewId,
            before: null,
            after: { decision: body.decision },
            businessWrites: [{ path: reviewPath, type: "set", data: decisionDoc }],
            responsePayload: decisionDoc
          });

          return Response.json(result);
        }

        if (method === "POST" && path === "/audit/append") {
          requireOrgRoles(actor, ["Super Admin", "Admin"]);
          const body = await readJsonBody(request);
          const result = await commitWithAudit(store, {
            requestId,
            actorUid: actor.uid,
            actorRole: actor.organizationRole,
            eventType: body?.eventType || "AUDIT_TEST_EVENT",
            targetType: body?.targetType || "test",
            targetId: body?.targetId || "stub",
            before: body?.before || null,
            after: body?.after || null,
            businessWrites: body?.businessWrites || [],
            responsePayload: { recorded: true }
          });
          return Response.json(result);
        }

        if (method === "GET" && path === "/audit/verify") {
          requireOrgRoles(actor, ["Super Admin"]);
          const fromSeq = Number(url.searchParams.get("fromSeq") || "1");
          const toSeqParam = url.searchParams.get("toSeq");
          const toSeq = toSeqParam ? Number(toSeqParam) : null;
          const report = await verifyAuditChain(store, { fromSeq, toSeq });
          return Response.json(report, { status: report.valid ? 200 : 409 });
        }

        return jsonError(404, "NOT_FOUND", "Endpoint not found");
      } catch (err) {
        if (err instanceof AuthorizationError) {
          return jsonError(err.status, err.code, err.message);
        }
        return jsonError(err.status || 500, err.code || "INTERNAL_ERROR", "Operation failed");
      }
    }
  };
}

const defaultApp = createApp();

export default {
  async fetch(request, env) {
    return defaultApp.handle(request, env);
  }
};
