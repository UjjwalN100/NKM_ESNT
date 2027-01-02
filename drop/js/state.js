export const ROOM_CODE_LENGTH = 6;
export const PEER_ID_PREFIX = 'nkm-drop-v1-';

export const CHUNK_SIZE = 64 * 1024; // 64 KB default fallback chunk size
export const MIN_CHUNK_SIZE = 16 * 1024; // 16 KB lower bound (unless SCTP max is smaller)
export const MAX_CHUNK_SIZE = 128 * 1024; // 128 KB upper bound for PeerJS raw ArrayBuffer
export const READ_WINDOW_BYTES = 2 * 1024 * 1024; // 2 MB bounded read-ahead window (mobile RAM-safe)
export const BUFFERED_HIGH_WATER_MARK = 4 * 1024 * 1024; // 4 MB backpressure pause
export const BUFFERED_LOW_WATER_MARK = 1024 * 1024; // 1 MB resume threshold
export const PROGRESS_THROTTLE_MS = 100; // Max ~10 progress repaints/sec

export const SOFT_WARNING_BYTES = 50 * 1024 * 1024; // 50 MB non-blocking per-file warning
export const HARD_LIMIT_BYTES = 100 * 1024 * 1024; // 100 MB hard per-file limit
export const RAM_WARNING_BYTES = 150 * 1024 * 1024; // 150 MB total unsaved received Blob warning
export const PREVIEW_MAX_BYTES = 25 * 1024 * 1024; // 25 MB image auto-preview RAM guard

export const MAX_SNIPPET_LENGTH = 8000;
export const CONNECT_TIMEOUT_MS = 20000;

// v1.3.2 Auto-resume & host pause constants
export const SESSION_STORAGE_KEY = 'nkm_drop_active_room_v1';
export const HOST_PAUSE_TIMEOUT_MS = 3 * 60 * 1000; // 3 minutes
export const RESUME_RETRY_DELAYS_MS = [600, 1200, 2500, 4000, 6000]; // 5 bounded attempts

export const VIEW_STATE = {
  IDLE: 'idle',
  SENDER_WAIT: 'sender_wait',
  RECEIVER_JOIN: 'receiver_join',
  CONNECTED: 'connected',
  ERROR: 'error',
};

export const QUEUE_STATUS = {
  QUEUED: 'queued',
  HASHING: 'hashing',
  AWAITING_CONSENT: 'awaiting_consent',
  SENDING: 'sending',
  SENT: 'sent',
  DECLINED: 'declined',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
};

const VALID_ROOM_RE = /^[A-Z0-9]{4,8}$/;

export function saveRoomSession(roomCode, isHost, storage = globalThis.sessionStorage) {
  try {
    const cleanCode = String(roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!VALID_ROOM_RE.test(cleanCode) || !storage) return false;
    storage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({ roomCode: cleanCode, isHost: Boolean(isHost), savedAt: Date.now() }),
    );
    return true;
  } catch {
    return false;
  }
}

export function loadRoomSession(storage = globalThis.sessionStorage) {
  try {
    if (!storage) return null;
    const raw = storage.getItem(SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    const roomCode = String(parsed.roomCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!VALID_ROOM_RE.test(roomCode)) return null;
    return { roomCode, isHost: Boolean(parsed.isHost) };
  } catch {
    return null;
  }
}

export function clearRoomSession(storage = globalThis.sessionStorage) {
  try {
    if (storage) storage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Ignore storage errors in restricted browser contexts.
  }
}
