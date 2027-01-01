import { MAX_SNIPPET_LENGTH, ROOM_CODE_LENGTH } from './state.js';

// Excludes visually ambiguous characters (0, O, 1, I)
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SHA256_HEX_RE = /^[a-f0-9]{64}$/;
const MIME_SAFE_RE = /^[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]*\/[a-zA-Z0-9][a-zA-Z0-9!#$&^_.+-]*$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export function generatePairingCode(length = ROOM_CODE_LENGTH) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < length; i += 1) {
    code += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return code;
}

export function normalizeRoomCode(raw) {
  return String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

/**
 * Strips path traversal, control chars, and OS-reserved filename characters.
 */
export function sanitizeFileName(raw) {
  const base = String(raw || '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/]/g, '_')
    .replace(/\.\.+/g, '.')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 120);
  return base || 'download.bin';
}

export function sanitizeMimeType(raw) {
  const s = String(raw || '').trim();
  return MIME_SAFE_RE.test(s) ? s.slice(0, 100) : 'application/octet-stream';
}

function sanitizeId(raw) {
  const s = String(raw || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return SAFE_ID_RE.test(s) ? s : '';
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return '0 B';
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB'];
  let val = n / 1024;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`;
}

export function isWebCryptoAvailable() {
  return Boolean(globalThis.crypto && globalThis.crypto.subtle);
}

export async function computeSha256Hex(arrayBuffer) {
  if (!isWebCryptoAvailable()) {
    throw new Error('Web Crypto API is unavailable. Serve over HTTPS or http://localhost.');
  }
  const digest = await globalThis.crypto.subtle.digest('SHA-256', arrayBuffer);
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Returns true strictly for http: and https: URLs.
 * Blocks javascript:, data:, vbscript:, file:, etc.
 */
export function isSafeHttpUrl(raw) {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Subpath-safe pairing link built dynamically from current window.location
 * so it works identically on localhost and GitHub Pages (/NKM_ESNT/drop/).
 */
export function buildPairingUrl(roomCode, locationObj = globalThis.location) {
  const cleanCode = normalizeRoomCode(roomCode);
  const base = `${locationObj.origin}${locationObj.pathname}`;
  const url = new URL(base);
  url.searchParams.set('room', cleanCode);
  return url.toString();
}

/**
 * Validates incoming bidirectional control messages over WebRTC DataChannel.
 * Every file control message must carry a valid transferId.
 */
export function validateControlMessage(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const type = raw.type;

  switch (type) {
    case 'file-offer': {
      const transferId = sanitizeId(raw.transferId);
      const size = Number(raw.size);
      if (!transferId || !Number.isFinite(size) || size < 0) return null;

      const sha256 =
        typeof raw.sha256 === 'string' && SHA256_HEX_RE.test(raw.sha256) ? raw.sha256 : '';
      const batchId = sanitizeId(raw.batchId);
      const rawBatchCount = Number(raw.batchCount);
      const batchCount =
        batchId && Number.isInteger(rawBatchCount) && rawBatchCount > 0 ? rawBatchCount : 1;
      const rawBatchTotalBytes = Number(raw.batchTotalBytes);
      const batchTotalBytes =
        batchId && Number.isFinite(rawBatchTotalBytes) && rawBatchTotalBytes >= 0
          ? Math.floor(rawBatchTotalBytes)
          : Math.floor(size);

      return {
        type: 'file-offer',
        transferId,
        name: sanitizeFileName(raw.name),
        size: Math.floor(size),
        mime: sanitizeMimeType(raw.mime),
        sha256,
        batchId,
        batchCount,
        batchTotalBytes,
      };
    }
    case 'file-accept':
    case 'file-decline':
    case 'cancel':
    case 'busy': {
      const transferId = sanitizeId(raw.transferId);
      if (!transferId) return null;
      return { type, transferId };
    }
    case 'done': {
      const transferId = sanitizeId(raw.transferId);
      const totalBytes = Number(raw.totalBytes);
      if (!transferId || !Number.isFinite(totalBytes) || totalBytes < 0) return null;
      const sha256 =
        typeof raw.sha256 === 'string' && SHA256_HEX_RE.test(raw.sha256) ? raw.sha256 : '';
      return {
        type: 'done',
        transferId,
        totalBytes: Math.floor(totalBytes),
        sha256,
      };
    }
    case 'text': {
      if (typeof raw.text !== 'string') return null;
      const text = raw.text.slice(0, MAX_SNIPPET_LENGTH);
      if (!text.trim()) return null;
      return { type: 'text', text };
    }
    default:
      return null;
  }
}
