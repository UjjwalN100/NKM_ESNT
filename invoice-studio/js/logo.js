import { MAX_LOGO_DATA_URL_LENGTH, SAFE_LOGO_DATA_URL_RE } from './state.js';

const ALLOWED_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_INPUT_BYTES = 2 * 1024 * 1024; // 2 MB raw file cap
const MAX_LOGO_WIDTH = 420;
const MAX_LOGO_HEIGHT = 160;

export function validateLogoFile(file) {
  if (!file) {
    return { ok: false, error: 'No image file selected.' };
  }

  const lowerName = String(file.name || '').toLowerCase();
  if (lowerName.endsWith('.svg') || file.type === 'image/svg+xml') {
    return {
      ok: false,
      error: 'SVG uploads are disabled for security. Please upload a PNG, JPEG, or WebP logo.',
    };
  }

  if (!ALLOWED_MIME_TYPES.has(file.type)) {
    return {
      ok: false,
      error: 'Unsupported file format. Please upload a PNG, JPEG, or WebP image.',
    };
  }

  if (file.size > MAX_INPUT_BYTES) {
    return {
      ok: false,
      error: 'Logo file is too large (max 2 MB). Please choose a smaller image.',
    };
  }

  return { ok: true };
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(file);
  });
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not decode the selected image.'));
    img.src = dataUrl;
  });
}

/**
 * Validates, resizes, and compresses a local logo file into a compact data URL
 * suitable for localStorage persistence across multiple drafts.
 */
export async function processLogoFile(file) {
  const check = validateLogoFile(file);
  if (!check.ok) return check;

  try {
    const rawDataUrl = await readFileAsDataUrl(file);
    const img = await loadImage(rawDataUrl);

    const srcW = img.naturalWidth || img.width;
    const srcH = img.naturalHeight || img.height;
    if (!srcW || !srcH) {
      return { ok: false, error: 'Selected image has invalid dimensions.' };
    }

    const scale = Math.min(1, MAX_LOGO_WIDTH / srcW, MAX_LOGO_HEIGHT / srcH);
    const targetW = Math.max(1, Math.round(srcW * scale));
    const targetH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { ok: false, error: 'Browser canvas is unavailable for image compression.' };
    }

    ctx.clearRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);

    // Prefer compact WebP (supports transparency); fallback to PNG if unsupported.
    let output = canvas.toDataURL('image/webp', 0.85);
    if (!SAFE_LOGO_DATA_URL_RE.test(output)) {
      output = canvas.toDataURL('image/png');
    }

    if (!SAFE_LOGO_DATA_URL_RE.test(output) || output.length > MAX_LOGO_DATA_URL_LENGTH) {
      return {
        ok: false,
        error: 'Compressed logo is still too large for local storage. Try a simpler image.',
      };
    }

    return { ok: true, dataUrl: output };
  } catch {
    return { ok: false, error: 'Could not process the selected image file.' };
  }
}
