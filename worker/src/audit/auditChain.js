import { canonicalJson, sha256Hex } from "../utils/crypto.js";

const GENESIS_HASH = "0".repeat(64);
const HEAD_PATH = "audit_meta/head";

/**
 * Computes the deterministic SHA-256 hash of an audit event.
 */
export async function computeAuditEventHash(eventWithoutHash) {
  return sha256Hex(canonicalJson(eventWithoutHash));
}

/**
 * Atomically commits business writes, idempotency marker, audit event, and head update.
 * Uses updateTime precondition on audit_meta/head to prevent chain forks (TRD Section 5.5).
 */
export async function getIdempotentResult(store, requestId) {
  if (!requestId || typeof requestId !== "string") {
    return null;
  }
  const existingReq = await store.getDocument(`idempotency/${requestId}`);
  if (!existingReq.exists) {
    return null;
  }
  return {
    replayed: true,
    response: existingReq.data.response,
    auditSequence: existingReq.data.auditSequence,
    auditHash: existingReq.data.auditHash
  };
}

export async function commitWithAudit(
  store,
  {
    requestId,
    actorUid,
    actorRole,
    eventType,
    targetType,
    targetId,
    before = null,
    after = null,
    outcome = "SUCCESS",
    businessWrites = [],
    responsePayload = { ok: true },
    maxRetries = 40
  }
) {
  if (!requestId || typeof requestId !== "string") {
    const err = new Error("Missing X-Request-Id for idempotent privileged operation");
    err.status = 400;
    err.code = "MISSING_REQUEST_ID";
    throw err;
  }

  const idempotencyPath = `idempotency/${requestId}`;

  // Check if this requestId was already committed.
  const existingReq = await store.getDocument(idempotencyPath);
  if (existingReq.exists) {
    return {
      replayed: true,
      response: existingReq.data.response,
      auditSequence: existingReq.data.auditSequence,
      auditHash: existingReq.data.auditHash
    };
  }

  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const headDoc = await store.getDocument(HEAD_PATH);
    const prevSeq = headDoc.exists ? headDoc.data.sequence : 0;
    const prevHash = headDoc.exists ? headDoc.data.hash : GENESIS_HASH;
    const nextSeq = prevSeq + 1;
    const timestamp = new Date().toISOString();

    const eventBody = {
      sequence: nextSeq,
      timestamp,
      actorUid,
      actorRole,
      eventType,
      targetType,
      targetId,
      before,
      after,
      outcome,
      requestId,
      prevHash
    };
    const hash = await computeAuditEventHash(eventBody);
    const auditEvent = { ...eventBody, hash };

    const writes = [
      ...businessWrites,
      {
        path: `audit_events/${nextSeq}`,
        type: "set",
        data: auditEvent,
        precondition: { exists: false }
      },
      {
        path: HEAD_PATH,
        type: "set",
        data: { sequence: nextSeq, hash, updatedAt: timestamp },
        precondition: headDoc.exists
          ? { updateTime: headDoc.updateTime }
          : { exists: false }
      },
      {
        path: idempotencyPath,
        type: "set",
        data: {
          requestId,
          actorUid,
          eventType,
          auditSequence: nextSeq,
          auditHash: hash,
          response: responsePayload,
          createdAt: timestamp
        },
        precondition: { exists: false }
      }
    ];

    try {
      await store.commit(writes);
      return {
        replayed: false,
        response: responsePayload,
        auditSequence: nextSeq,
        auditHash: hash,
        retriesUsed: attempt
      };
    } catch (err) {
      if (err.code === "ABORTED_PRECONDITION") {
        // Re-check idempotency in case another identical request won.
        const replayCheck = await store.getDocument(idempotencyPath);
        if (replayCheck.exists) {
          return {
            replayed: true,
            response: replayCheck.data.response,
            auditSequence: replayCheck.data.auditSequence,
            auditHash: replayCheck.data.auditHash
          };
        }
        if (attempt < maxRetries) {
          const backoffMs = Math.min(40, 2 + attempt * 2) + Math.floor(Math.random() * 15);
          await new Promise((r) => setTimeout(r, backoffMs));
          continue;
        }
      }
      throw err;
    }
  }

  const conflictErr = new Error("Audit head contention exceeded retry limit");
  conflictErr.status = 409;
  conflictErr.code = "AUDIT_CONTENTION";
  throw conflictErr;
}

/**
 * Verifies the audit hash chain from sequence 1 to head.
 */
export async function verifyAuditChain(store, { fromSeq = 1, toSeq = null } = {}) {
  const headDoc = await store.getDocument(HEAD_PATH);
  if (!headDoc.exists) {
    return { valid: true, headSequence: 0, checkedCount: 0, headHash: GENESIS_HASH };
  }

  const targetEnd = toSeq !== null ? Math.min(toSeq, headDoc.data.sequence) : headDoc.data.sequence;
  let expectedPrevHash = GENESIS_HASH;
  if (fromSeq > 1) {
    const prevDoc = await store.getDocument(`audit_events/${fromSeq - 1}`);
    if (!prevDoc.exists) {
      return { valid: false, error: `Missing predecessor event ${fromSeq - 1}` };
    }
    expectedPrevHash = prevDoc.data.hash;
  }

  let checkedCount = 0;
  for (let seq = fromSeq; seq <= targetEnd; seq += 1) {
    const evDoc = await store.getDocument(`audit_events/${seq}`);
    if (!evDoc.exists) {
      return { valid: false, brokenAt: seq, error: `Gap in audit chain at sequence ${seq}` };
    }
    const { hash, ...rest } = evDoc.data;
    if (rest.sequence !== seq) {
      return { valid: false, brokenAt: seq, error: `Sequence mismatch at ${seq}` };
    }
    if (rest.prevHash !== expectedPrevHash) {
      return { valid: false, brokenAt: seq, error: `prevHash mismatch at ${seq}` };
    }
    const recomputed = await computeAuditEventHash(rest);
    if (recomputed !== hash) {
      return { valid: false, brokenAt: seq, error: `Hash tampering detected at ${seq}` };
    }
    expectedPrevHash = hash;
    checkedCount += 1;
  }

  if (targetEnd === headDoc.data.sequence && expectedPrevHash !== headDoc.data.hash) {
    return { valid: false, error: "Head hash does not match last audit event" };
  }

  return {
    valid: true,
    headSequence: headDoc.data.sequence,
    headHash: headDoc.data.hash,
    checkedCount
  };
}
