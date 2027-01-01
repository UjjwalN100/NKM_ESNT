export const ROOM_CODE_LENGTH = 6;
export const PEER_ID_PREFIX = 'nkm-drop-v1-';

export const CHUNK_SIZE = 64 * 1024; // 64 KB chunks
export const BUFFERED_HIGH_WATER_MARK = 1024 * 1024; // 1 MB backpressure pause
export const BUFFERED_LOW_WATER_MARK = 256 * 1024; // 256 KB resume threshold

export const SOFT_WARNING_BYTES = 50 * 1024 * 1024; // 50 MB non-blocking per-file warning
export const HARD_LIMIT_BYTES = 100 * 1024 * 1024; // 100 MB hard per-file limit
export const RAM_WARNING_BYTES = 150 * 1024 * 1024; // 150 MB total unsaved received Blob warning
export const PREVIEW_MAX_BYTES = 25 * 1024 * 1024; // 25 MB image auto-preview RAM guard

export const MAX_SNIPPET_LENGTH = 8000;
export const CONNECT_TIMEOUT_MS = 20000;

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
