import { normalizeRoomCode } from './security.js';

/**
 * Safely extracts a valid pairing code from either a full NKM Drop URL
 * (e.g. https://ujjwaln100.github.io/NKM_ESNT/drop/?room=K7M4P2)
 * or a plain alphanumeric room code (e.g. K7M4P2).
 * Rejects javascript:, data:, and unrelated payloads.
 */
export function extractRoomCodeFromQr(rawText) {
  if (typeof rawText !== 'string') return '';
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 512) return '';

  // Case 1: Try parsing as http/https URL and read ?room= query param
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      const room = normalizeRoomCode(parsed.searchParams.get('room'));
      return room.length >= 4 ? room : '';
    } catch {
      return '';
    }
  }

  // Case 2: Plain room code only (4–8 alphanumeric chars)
  if (/^[a-zA-Z0-9-]{4,8}$/.test(trimmed)) {
    const clean = normalizeRoomCode(trimmed);
    return clean.length >= 4 ? clean : '';
  }

  return '';
}

/**
 * Lightweight client-side rear-camera QR scanner.
 * Prefers jsQR (cross-browser incl. iOS Safari) and falls back to native BarcodeDetector.
 * Always stops all camera tracks cleanly on decode, cancel, or error.
 */
export class QrScanner {
  constructor() {
    this.stream = null;
    this.videoEl = null;
    this.canvasEl = null;
    this.ctx = null;
    this.running = false;
    this.rafId = null;
    this.lastScanMs = 0;
    this.detector = null;
  }

  isActive() {
    return this.running;
  }

  async start(videoEl, canvasEl, { onCode, onError } = {}) {
    this.stop();

    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      onError?.('Camera access requires HTTPS and a modern browser. Enter the 6-character code instead.');
      return false;
    }

    const hasJsQr = typeof window.jsQR === 'function';
    const hasBarcodeDetector = typeof window.BarcodeDetector === 'function';
    if (!hasJsQr && !hasBarcodeDetector) {
      onError?.('QR scanner library failed to load. Check your connection or enter the code manually.');
      return false;
    }

    if (!hasJsQr && hasBarcodeDetector) {
      try {
        this.detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      } catch {
        this.detector = null;
      }
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });
    } catch (err) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        onError?.('Camera permission was denied. Allow camera access in browser settings or type the code.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        onError?.('No camera found on this device. Enter the 6-character code instead.');
      } else {
        onError?.('Could not open the camera. Enter the 6-character code instead.');
      }
      return false;
    }

    this.videoEl = videoEl;
    this.canvasEl = canvasEl;
    this.ctx = canvasEl.getContext('2d', { willReadFrequently: true });
    this.videoEl.srcObject = this.stream;
    this.videoEl.setAttribute('playsinline', 'true');
    this.videoEl.muted = true;

    try {
      await this.videoEl.play();
    } catch {
      this.stop();
      onError?.('Could not start camera preview. Try again or enter the code manually.');
      return false;
    }

    this.running = true;
    const scanLoop = async (timestamp) => {
      if (!this.running || !this.videoEl) return;

      // Throttle decoding to ~8 scans/sec to save mobile battery
      if (timestamp - this.lastScanMs >= 120 && this.videoEl.readyState >= 2) {
        this.lastScanMs = timestamp;
        const found = await this._decodeCurrentFrame();
        if (found) {
          this.stop();
          onCode?.(found);
          return;
        }
      }

      this.rafId = window.requestAnimationFrame(scanLoop);
    };

    this.rafId = window.requestAnimationFrame(scanLoop);
    return true;
  }

  async _decodeCurrentFrame() {
    const v = this.videoEl;
    if (!v || !v.videoWidth || !v.videoHeight) return '';

    if (typeof window.jsQR === 'function' && this.ctx && this.canvasEl) {
      const maxDim = 480;
      const scale = Math.min(1, maxDim / Math.max(v.videoWidth, v.videoHeight));
      const w = Math.max(1, Math.round(v.videoWidth * scale));
      const h = Math.max(1, Math.round(v.videoHeight * scale));
      this.canvasEl.width = w;
      this.canvasEl.height = h;
      this.ctx.drawImage(v, 0, 0, w, h);
      const imageData = this.ctx.getImageData(0, 0, w, h);
      const decoded = window.jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });
      if (decoded?.data) {
        const room = extractRoomCodeFromQr(decoded.data);
        if (room) return room;
      }
      return '';
    }

    if (this.detector) {
      try {
        const codes = await this.detector.detect(v);
        for (const c of codes) {
          const room = extractRoomCodeFromQr(c.rawValue);
          if (room) return room;
        }
      } catch {
        // Ignore transient frame decode errors.
      }
    }

    return '';
  }

  stop() {
    this.running = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // Ignore track stop errors.
        }
      }
      this.stream = null;
    }
    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.srcObject = null;
      } catch {
        // Ignore video reset errors.
      }
    }
  }
}
