import { normalizeRoomCode } from './security.js';

const ROOM_CODE_STRICT_RE = /^[A-Z0-9]{6}$/;

/**
 * Strictly extracts a valid 6-character NKM Drop room code from either:
 * 1. A matching same-origin & same-path URL containing ?room=<6-char code>, OR
 * 2. A plain 6-character room code (e.g. K7M4P2).
 * Rejects arbitrary external URLs (https://evil.com), javascript:, data:, etc.
 */
export function extractRoomCodeFromQr(rawText, locationObj = globalThis.location) {
  if (typeof rawText !== 'string') return '';
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 512) return '';

  // Case 1: URL — must strictly match current origin + pathname (never navigate externally)
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
      if (locationObj && locationObj.origin && locationObj.pathname) {
        const normalizePath = (p) => (p.endsWith('/index.html') ? p.slice(0, -10) : p);
        if (parsed.origin !== locationObj.origin) return '';
        if (normalizePath(parsed.pathname) !== normalizePath(locationObj.pathname)) return '';
      } else {
        return '';
      }
      const room = normalizeRoomCode(parsed.searchParams.get('room'));
      return ROOM_CODE_STRICT_RE.test(room) ? room : '';
    } catch {
      return '';
    }
  }

  // Case 2: Plain 6-character room code only
  const clean = normalizeRoomCode(trimmed);
  if (/^[a-zA-Z0-9-]{6,8}$/.test(trimmed) && ROOM_CODE_STRICT_RE.test(clean)) {
    return clean;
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
    } catch (firstErr) {
      const firstName = firstErr?.name || '';
      if (firstName === 'NotAllowedError' || firstName === 'PermissionDeniedError') {
        onError?.(
          'Camera permission was denied. Allow camera access in browser settings, use "Take QR Photo", or type the code.',
        );
        return false;
      }
      // Fallback for mobile drivers / webviews rejecting facingMode constraints
      try {
        this.stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      } catch (err) {
        const name = err?.name || '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          onError?.(
            'Camera permission was denied. Allow camera access in browser settings, use "Take QR Photo", or type the code.',
          );
        } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
          onError?.('No camera found on this device. Enter the 6-character code instead.');
        } else {
          onError?.(
            'Could not open live camera in this browser. Try "Take QR Photo" below or enter the code.',
          );
        }
        return false;
      }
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

/**
 * Decodes a QR room code from a static image/photo captured via the native
 * mobile camera (<input type="file" accept="image/*" capture="environment">).
 * Works even in mobile webviews that block live getUserMedia streams.
 */
export async function decodeQrFromImageFile(file) {
  if (!file) return '';

  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read photo.'));
    reader.readAsDataURL(file);
  });

  const img = await new Promise((resolve, reject) => {
    const node = new Image();
    node.onload = () => resolve(node);
    node.onerror = () => reject(new Error('Could not decode photo.'));
    node.src = dataUrl;
  });

  const maxDim = 1024;
  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const scale = Math.min(1, maxDim / Math.max(srcW, srcH));
  const w = Math.max(1, Math.round(srcW * scale));
  const h = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);

  if (typeof window.jsQR === 'function') {
    const imageData = ctx.getImageData(0, 0, w, h);
    const decoded = window.jsQR(imageData.data, w, h, { inversionAttempts: 'attemptBoth' });
    if (decoded?.data) {
      const room = extractRoomCodeFromQr(decoded.data);
      if (room) return room;
    }
  }

  if (typeof window.BarcodeDetector === 'function') {
    try {
      const detector = new window.BarcodeDetector({ formats: ['qr_code'] });
      const codes = await detector.detect(canvas);
      for (const c of codes) {
        const room = extractRoomCodeFromQr(c.rawValue);
        if (room) return room;
      }
    } catch {
      // Ignore fallback errors.
    }
  }

  return '';
}
