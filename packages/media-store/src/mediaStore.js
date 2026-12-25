/**
 * Provider-agnostic MediaStore Adapter & Security Validator (TRD Section 12.4 & PoC-2).
 */

import { sha256Hex } from "../../../worker/src/utils/crypto.js";

export const ALLOWED_MIME_TYPES = new Map([
  ["image/png", "png"],
  ["image/jpeg", "jpg"],
  ["image/webp", "webp"],
  ["image/gif", "gif"],
  ["image/svg+xml", "svg"],
  ["application/pdf", "pdf"]
]);

export function detectFileSignature(bytes) {
  if (!bytes || bytes.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "image/png";
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  // GIF: GIF87a / GIF89a
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return "image/gif";
  // WEBP: RIFF....WEBP
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return "image/webp";
  // PDF: %PDF-
  if (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46 && bytes[4] === 0x2d) {
    return "application/pdf";
  }
  const headText = new TextDecoder().decode(bytes.slice(0, 256)).trim().toLowerCase();
  if (headText.startsWith("<svg") || (headText.startsWith("<?xml") && headText.includes("<svg"))) {
    return "image/svg+xml";
  }
  return null;
}

export function sanitizeSvg(svgText) {
  return svgText
    .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, "")
    .replace(/<foreignObject[\s\S]*?>[\s\S]*?<\/foreignObject>/gi, "")
    .replace(/\son[a-z]+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/(?:href|xlink:href)\s*=\s*(['"])\s*(?:javascript|data):[\s\S]*?\1/gi, "");
}

export class MediaStoreError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export class LocalSimulatedMediaStore {
  constructor({
    maxStorageBytes = 50 * 1024 * 1024, // configurable cap for testing
    maxFileBytes = 5 * 1024 * 1024,
    signingSecret = "poc2-ephemeral-signing-key",
    nowMs = () => Date.now()
  } = {}) {
    this.maxStorageBytes = maxStorageBytes;
    this.maxFileBytes = maxFileBytes;
    this.signingSecret = signingSecret;
    this.nowMs = nowMs;
    this.objects = new Map();
    this.tickets = new Map();
    this.usedBytes = 0;
  }

  async createUploadTarget({ key, size, mimeType, expectedSha256, projectId, uploaderUid }) {
    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      throw new MediaStoreError(400, "UNSUPPORTED_MIME", `MIME type ${mimeType} is not allowed`);
    }
    if (size <= 0 || size > this.maxFileBytes) {
      throw new MediaStoreError(413, "FILE_TOO_LARGE", `File size ${size} exceeds limit ${this.maxFileBytes}`);
    }
    if (this.usedBytes + size > this.maxStorageBytes) {
      throw new MediaStoreError(507, "STORAGE_CAP_EXCEEDED", "Free storage cap reached; no overage allowed");
    }
    const ticketId = `tkt-${Math.random().toString(36).slice(2, 10)}`;
    this.tickets.set(ticketId, {
      key,
      size,
      mimeType,
      expectedSha256,
      projectId,
      uploaderUid,
      createdAtMs: this.nowMs()
    });
    return { ticketId, key, expiresAtMs: this.nowMs() + 300000 };
  }

  async uploadWithTicket(ticketId, bytes, { interrupted = false } = {}) {
    const ticket = this.tickets.get(ticketId);
    if (!ticket) throw new MediaStoreError(404, "TICKET_NOT_FOUND", "Upload ticket not found");
    if (interrupted) {
      throw new MediaStoreError(499, "UPLOAD_INTERRUPTED", "Upload interrupted before completion");
    }
    if (bytes.length !== ticket.size) {
      throw new MediaStoreError(400, "SIZE_MISMATCH", "Uploaded byte length does not match ticket");
    }
    const detected = detectFileSignature(bytes);
    if (detected !== ticket.mimeType) {
      throw new MediaStoreError(400, "SIGNATURE_MISMATCH", `File signature ${detected} != ${ticket.mimeType}`);
    }
    let finalBytes = bytes;
    if (ticket.mimeType === "image/svg+xml") {
      const cleaned = sanitizeSvg(new TextDecoder().decode(bytes));
      finalBytes = new TextEncoder().encode(cleaned);
    }
    const actualSha = await sha256Hex(finalBytes);
    if (ticket.expectedSha256 && actualSha !== ticket.expectedSha256 && ticket.mimeType !== "image/svg+xml") {
      throw new MediaStoreError(400, "HASH_MISMATCH", "SHA-256 checksum mismatch");
    }
    if (this.usedBytes + finalBytes.length > this.maxStorageBytes) {
      throw new MediaStoreError(507, "STORAGE_CAP_EXCEEDED", "Free storage cap reached");
    }
    this.objects.set(ticket.key, {
      bytes: finalBytes,
      size: finalBytes.length,
      mimeType: ticket.mimeType,
      sha256: actualSha,
      projectId: ticket.projectId,
      uploaderUid: ticket.uploaderUid,
      references: 0,
      createdAtMs: this.nowMs()
    });
    this.usedBytes += finalBytes.length;
    this.tickets.delete(ticketId);
    return { key: ticket.key, sha256: actualSha, size: finalBytes.length };
  }

  async headObject(key) {
    const obj = this.objects.get(key);
    if (!obj) return null;
    return {
      key,
      size: obj.size,
      mimeType: obj.mimeType,
      sha256: obj.sha256,
      references: obj.references
    };
  }

  async createDownloadUrl(key, { ttlSec = 300, requesterActive = true, isProjectMember = true } = {}) {
    if (!requesterActive || !isProjectMember) {
      throw new MediaStoreError(403, "ACCESS_DENIED", "Unauthorized media access");
    }
    const obj = this.objects.get(key);
    if (!obj) throw new MediaStoreError(404, "NOT_FOUND", "Media object not found");
    const expiresAtMs = this.nowMs() + ttlSec * 1000;
    const sig = await sha256Hex(`${this.signingSecret}:${key}:${expiresAtMs}`);
    return `https://media.local/download?key=${encodeURIComponent(key)}&exp=${expiresAtMs}&sig=${sig}`;
  }

  async downloadFromSignedUrl(urlStr) {
    const u = new URL(urlStr);
    const key = u.searchParams.get("key");
    const exp = Number(u.searchParams.get("exp"));
    const sig = u.searchParams.get("sig");
    const expectedSig = await sha256Hex(`${this.signingSecret}:${key}:${exp}`);
    if (sig !== expectedSig) {
      throw new MediaStoreError(403, "INVALID_SIGNATURE", "Invalid download URL signature");
    }
    if (this.nowMs() > exp) {
      throw new MediaStoreError(403, "URL_EXPIRED", "Signed download URL has expired");
    }
    const obj = this.objects.get(key);
    if (!obj) throw new MediaStoreError(404, "NOT_FOUND", "Media object not found");
    return obj.bytes;
  }

  async deleteObject(key) {
    const obj = this.objects.get(key);
    if (!obj) throw new MediaStoreError(404, "NOT_FOUND", "Media object not found");
    if (obj.references > 0) {
      throw new MediaStoreError(409, "ASSET_REFERENCED", "Cannot delete referenced media asset");
    }
    this.usedBytes -= obj.size;
    this.objects.delete(key);
    return { deleted: true, key };
  }

  async listObjects(prefix = "") {
    return [...this.objects.keys()].filter((k) => k.startsWith(prefix));
  }
}
