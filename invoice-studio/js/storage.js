import {
  SCHEMA_VERSION,
  createDefaultState,
  generateDraftId,
  incrementDocNumber,
  sanitizeState,
} from './state.js';
import { buildSafeFilename } from './format.js';

export const LEGACY_STORAGE_KEY_V1 = 'nkm_esnt_invoice_studio_v1';
export const STORAGE_KEY = 'nkm_esnt_invoice_studio_current_v2';
export const DRAFTS_LIST_KEY = 'nkm_esnt_invoice_studio_drafts_v2';
const MAX_SAVED_DRAFTS = 50;

function isQuotaError(err) {
  return Boolean(
    err &&
      (err.name === 'QuotaExceededError' ||
        err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
        err.code === 22 ||
        err.code === 1014),
  );
}

function writeStorageItem(key, value) {
  try {
    window.localStorage.setItem(key, value);
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: isQuotaError(err) ? 'quota' : 'unavailable' };
  }
}

/**
 * Loads current active draft from localStorage.
 * Seamlessly migrates existing v1 drafts into v2 without data loss.
 */
export function loadDraft() {
  try {
    const rawV2 = window.localStorage.getItem(STORAGE_KEY);
    if (rawV2) {
      const parsed = JSON.parse(rawV2);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { state: createDefaultState(), recovered: true, hasSavedDraft: false, migrated: false };
      }
      return { state: sanitizeState(parsed), recovered: false, hasSavedDraft: true, migrated: false };
    }

    const rawV1 = window.localStorage.getItem(LEGACY_STORAGE_KEY_V1);
    if (rawV1) {
      const parsedV1 = JSON.parse(rawV1);
      if (!parsedV1 || typeof parsedV1 !== 'object' || Array.isArray(parsedV1)) {
        return { state: createDefaultState(), recovered: true, hasSavedDraft: false, migrated: false };
      }
      const migratedState = sanitizeState(parsedV1);
      writeStorageItem(STORAGE_KEY, JSON.stringify({ ...migratedState, schemaVersion: SCHEMA_VERSION }));
      return { state: migratedState, recovered: false, hasSavedDraft: true, migrated: true };
    }

    return { state: createDefaultState(), recovered: false, hasSavedDraft: false, migrated: false };
  } catch {
    return { state: createDefaultState(), recovered: true, hasSavedDraft: false, migrated: false };
  }
}

export function saveDraft(state) {
  const payload = {
    ...state,
    schemaVersion: SCHEMA_VERSION,
  };
  return writeStorageItem(STORAGE_KEY, JSON.stringify(payload));
}

export function clearDraft() {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
    window.localStorage.removeItem(LEGACY_STORAGE_KEY_V1);
  } catch {
    // Ignore storage errors in restricted browser contexts.
  }
}

/**
 * Loads saved drafts list, skipping any individually corrupted records.
 */
export function loadDraftsList() {
  try {
    const raw = window.localStorage.getItem(DRAFTS_LIST_KEY);
    if (!raw) return { drafts: [], recovered: false };
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return { drafts: [], recovered: true };
    }

    const drafts = [];
    let skipped = false;
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object' || !entry.doc || typeof entry.doc !== 'object') {
        skipped = true;
        continue;
      }
      const doc = sanitizeState(entry.doc);
      const id =
        typeof entry.id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(entry.id)
          ? entry.id
          : doc.draftId || generateDraftId();
      doc.draftId = id;
      const savedAt = typeof entry.savedAt === 'string' ? entry.savedAt : new Date().toISOString();
      drafts.push({ id, savedAt, doc });
    }

    return { drafts: drafts.slice(0, MAX_SAVED_DRAFTS), recovered: skipped };
  } catch {
    return { drafts: [], recovered: true };
  }
}

function persistDraftsList(drafts) {
  return writeStorageItem(DRAFTS_LIST_KEY, JSON.stringify(drafts.slice(0, MAX_SAVED_DRAFTS)));
}

export function saveDraftToList(state) {
  const { drafts } = loadDraftsList();
  const id = state.draftId || generateDraftId();
  const savedAt = new Date().toISOString();
  const doc = sanitizeState({ ...state, draftId: id });

  const existingIndex = drafts.findIndex((entry) => entry.id === id);
  let nextDrafts;
  if (existingIndex >= 0) {
    nextDrafts = [...drafts];
    nextDrafts[existingIndex] = { id, savedAt, doc };
  } else {
    nextDrafts = [{ id, savedAt, doc }, ...drafts];
  }

  const writeResult = persistDraftsList(nextDrafts);
  if (!writeResult.ok) {
    return { ok: false, reason: writeResult.reason, drafts };
  }

  return { ok: true, id, doc, drafts: nextDrafts.slice(0, MAX_SAVED_DRAFTS) };
}

export function duplicateDraftInList(id) {
  const { drafts } = loadDraftsList();
  const source = drafts.find((entry) => entry.id === id);
  if (!source) {
    return { ok: false, reason: 'missing', drafts };
  }

  const newId = generateDraftId();
  const savedAt = new Date().toISOString();
  const clonedDoc = sanitizeState({
    ...source.doc,
    draftId: newId,
    docNumber: incrementDocNumber(source.doc.docNumber, source.doc.docMode),
  });

  const nextDrafts = [{ id: newId, savedAt, doc: clonedDoc }, ...drafts];
  const writeResult = persistDraftsList(nextDrafts);
  if (!writeResult.ok) {
    return { ok: false, reason: writeResult.reason, drafts };
  }

  return { ok: true, id: newId, doc: clonedDoc, drafts: nextDrafts.slice(0, MAX_SAVED_DRAFTS) };
}

export function deleteDraftFromList(id) {
  const { drafts } = loadDraftsList();
  const nextDrafts = drafts.filter((entry) => entry.id !== id);
  const writeResult = persistDraftsList(nextDrafts);
  if (!writeResult.ok) {
    return { ok: false, reason: writeResult.reason, drafts };
  }
  return { ok: true, drafts: nextDrafts };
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
 * Validates imported JSON text (v1 or v2) before applying it to app state.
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
