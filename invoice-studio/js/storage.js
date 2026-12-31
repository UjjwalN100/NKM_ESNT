import { SCHEMA_VERSION, createDefaultState, sanitizeState } from './state.js';
import { buildSafeFilename } from './format.js';

export const STORAGE_KEY = 'nkm_esnt_invoice_studio_v1';

/**
 * Loads and validates saved state from localStorage.
 * Recovers gracefully if storage is disabled, empty, or corrupted.
 */
export function loadDraft() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { state: createDefaultState(), recovered: false, hasSavedDraft: false };
    }
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { state: createDefaultState(), recovered: true, hasSavedDraft: false };
    }
    return { state: sanitizeState(parsed), recovered: false, hasSavedDraft: true };
  } catch {
    return { state: createDefaultState(), recovered: true, hasSavedDraft: false };
  }
}

export function saveDraft(state) {
  try {
    const payload = {
      ...state,
      schemaVersion: SCHEMA_VERSION,
    };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

export function clearDraft() {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore storage errors in restricted browser contexts.
  }
}

export function exportStateAsJson(state) {
  const payload = {
    ...state,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = buildSafeFilename(state.docNumber, state.docMode);
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Validates imported JSON text before applying it to app state.
 */
export function parseAndValidateImport(jsonText) {
  if (typeof jsonText !== 'string' || !jsonText.trim()) {
    return { ok: false, error: 'The selected file is empty.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: 'Invalid JSON file. Please check the file contents.' };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, error: 'Invalid backup format: expected a JSON object.' };
  }

  const hasRecognizedFields =
    typeof parsed.schemaVersion === 'number' ||
    Array.isArray(parsed.items) ||
    typeof parsed.docMode === 'string';

  if (!hasRecognizedFields) {
    return {
      ok: false,
      error: 'This JSON file does not match the Invoice & Estimate Studio schema.',
    };
  }

  if (parsed.schemaVersion !== undefined) {
    if (typeof parsed.schemaVersion !== 'number' || !Number.isFinite(parsed.schemaVersion)) {
      return {
        ok: false,
        error: 'Invalid schemaVersion in imported JSON file.',
      };
    }
    if (parsed.schemaVersion > SCHEMA_VERSION) {
      return {
        ok: false,
        error: `Unsupported schema version (${parsed.schemaVersion}). Please use the latest version of the app.`,
      };
    }
  }

  return { ok: true, state: sanitizeState(parsed) };
}
