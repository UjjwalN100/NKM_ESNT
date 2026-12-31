export const SCHEMA_VERSION = 2;

export const SUPPORTED_CURRENCIES = ['USD', 'INR', 'EUR', 'GBP'];

export const DEFAULT_ACCENT_COLOR = '#1e3a8a';

export const MAX_LOGO_DATA_URL_LENGTH = 250_000;

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const SAFE_ID_RE = /^[a-zA-Z0-9_-]{1,80}$/;
export const SAFE_LOGO_DATA_URL_RE = /^data:image\/(png|jpeg|webp);base64,[a-zA-Z0-9+/=]+$/;

let itemCounter = 0;
let draftCounter = 0;

export function generateItemId() {
  itemCounter += 1;
  return `item-${Date.now()}-${itemCounter}`;
}

export function generateDraftId() {
  draftCounter += 1;
  return `draft-${Date.now()}-${draftCounter}`;
}

/**
 * Increments the trailing integer in a document number while preserving zero-padding.
 * Example: 'INV-2027-042' -> 'INV-2027-043', 'EST-009' -> 'EST-010'.
 */
export function incrementDocNumber(docNumber, docMode = 'invoice') {
  const raw = typeof docNumber === 'string' ? docNumber.trim() : '';
  const match = raw.match(/^(.*?)(\d+)$/);
  if (match) {
    const [, prefix, digits] = match;
    const next = String(Number(digits) + 1).padStart(digits.length, '0');
    return `${prefix}${next}`;
  }
  const fallbackPrefix = docMode === 'estimate' ? 'EST' : 'INV';
  const year = new Date().getFullYear();
  return raw ? `${raw}-002` : `${fallbackPrefix}-${year}-001`;
}

export function getTodayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function addDaysIsoDate(isoDate, days) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  const ny = dt.getFullYear();
  const nm = String(dt.getMonth() + 1).padStart(2, '0');
  const nd = String(dt.getDate()).padStart(2, '0');
  return `${ny}-${nm}-${nd}`;
}

export function createEmptyItem() {
  return {
    id: generateItemId(),
    description: '',
    quantity: 1,
    rate: 0,
  };
}

export function createDefaultState() {
  const issueDate = getTodayIsoDate();
  const dueDate = addDaysIsoDate(issueDate, 14);

  return {
    schemaVersion: SCHEMA_VERSION,
    draftId: '',
    docMode: 'invoice',
    docNumber: 'INV-2027-001',
    currency: 'USD',
    issueDate,
    dueDate,
    sender: {
      name: '',
      email: '',
      phone: '',
      address: '',
      taxId: '',
    },
    client: {
      name: '',
      email: '',
      phone: '',
      address: '',
      taxId: '',
    },
    items: [createEmptyItem()],
    discountPercent: 0,
    taxLabel: 'Tax',
    taxPercent: 0,
    gstSplit: false,
    accentColor: DEFAULT_ACCENT_COLOR,
    logoDataUrl: '',
    showSignature: false,
    signatureName: '',
    signatureTitle: '',
    paymentDetails: '',
    notes: '',
  };
}

function asString(value, fallback = '', maxLen = 2000) {
  if (typeof value !== 'string') return fallback;
  return value.slice(0, maxLen);
}

function asClampedNumber(value, min = 0, max = Number.MAX_SAFE_INTEGER, fallback = 0) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function asIsoDate(value, fallback) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return value;
  }
  return fallback;
}

export function sanitizeLogoDataUrl(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_LOGO_DATA_URL_LENGTH) return '';
  return SAFE_LOGO_DATA_URL_RE.test(trimmed) ? trimmed : '';
}

function sanitizeParty(rawParty) {
  const p = rawParty && typeof rawParty === 'object' ? rawParty : {};
  return {
    name: asString(p.name, '', 200),
    email: asString(p.email, '', 200),
    phone: asString(p.phone, '', 80),
    address: asString(p.address, '', 600),
    taxId: asString(p.taxId, '', 100),
  };
}

function sanitizeItem(rawItem) {
  const item = rawItem && typeof rawItem === 'object' ? rawItem : {};
  const rawId = typeof item.id === 'string' ? item.id.trim() : '';
  return {
    id: SAFE_ID_RE.test(rawId) ? rawId : generateItemId(),
    description: asString(item.description, '', 500),
    quantity: asClampedNumber(item.quantity, 0, 1_000_000, 0),
    rate: asClampedNumber(item.rate, 0, 1_000_000_000, 0),
  };
}

/**
 * Validates and migrates untrusted state objects (including schemaVersion: 1 drafts)
 * into a complete, safe v2 state object.
 */
export function sanitizeState(raw) {
  const defaults = createDefaultState();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return defaults;
  }

  const rawDraftId = typeof raw.draftId === 'string' ? raw.draftId.trim() : '';
  const docMode = raw.docMode === 'estimate' ? 'estimate' : 'invoice';
  const currency = SUPPORTED_CURRENCIES.includes(raw.currency) ? raw.currency : defaults.currency;
  const accentColor =
    typeof raw.accentColor === 'string' && HEX_COLOR_RE.test(raw.accentColor)
      ? raw.accentColor.toLowerCase()
      : defaults.accentColor;

  const rawItems = Array.isArray(raw.items) ? raw.items.slice(0, 200) : [];
  const items = rawItems.length > 0 ? rawItems.map(sanitizeItem) : [createEmptyItem()];

  return {
    schemaVersion: SCHEMA_VERSION,
    draftId: SAFE_ID_RE.test(rawDraftId) ? rawDraftId : '',
    docMode,
    docNumber: asString(raw.docNumber, defaults.docNumber, 100),
    currency,
    issueDate: asIsoDate(raw.issueDate, defaults.issueDate),
    dueDate: asIsoDate(raw.dueDate, defaults.dueDate),
    sender: sanitizeParty(raw.sender),
    client: sanitizeParty(raw.client),
    items,
    discountPercent: asClampedNumber(raw.discountPercent, 0, 100, 0),
    taxLabel: asString(raw.taxLabel, 'Tax', 40).trim() || 'Tax',
    taxPercent: asClampedNumber(raw.taxPercent, 0, 100, 0),
    gstSplit: Boolean(raw.gstSplit),
    accentColor,
    logoDataUrl: sanitizeLogoDataUrl(raw.logoDataUrl),
    showSignature: Boolean(raw.showSignature),
    signatureName: asString(raw.signatureName, '', 120),
    signatureTitle: asString(raw.signatureTitle, '', 120),
    paymentDetails: asString(raw.paymentDetails, '', 1500),
    notes: asString(raw.notes, '', 1500),
  };
}
