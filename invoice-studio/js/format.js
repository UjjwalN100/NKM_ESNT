const CURRENCY_LOCALE_MAP = {
  USD: 'en-US',
  INR: 'en-IN',
  EUR: 'en-IE',
  GBP: 'en-GB',
};

const formatterCache = new Map();

export function formatCurrency(amount, currencyCode = 'USD') {
  const code = CURRENCY_LOCALE_MAP[currencyCode] ? currencyCode : 'USD';
  const locale = CURRENCY_LOCALE_MAP[code];

  if (!formatterCache.has(code)) {
    formatterCache.set(
      code,
      new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: code,
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    );
  }

  const safe = Number.isFinite(amount) ? amount : 0;
  return formatterCache.get(code).format(safe);
}

export function formatPercent(value) {
  const n = Number.isFinite(value) ? value : 0;
  return `${Number(n.toFixed(4))}%`;
}

export function formatDate(isoDate) {
  if (typeof isoDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) {
    return '—';
  }
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  if (Number.isNaN(dt.getTime())) return '—';
  return new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  }).format(dt);
}

/**
 * Returns '#0f172a' or '#ffffff' depending on accent color brightness
 * so text over custom accent backgrounds stays readable.
 */
export function getContrastTextColor(hexColor) {
  if (typeof hexColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hexColor)) {
    return '#ffffff';
  }
  const r = parseInt(hexColor.slice(1, 3), 16);
  const g = parseInt(hexColor.slice(3, 5), 16);
  const b = parseInt(hexColor.slice(5, 7), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 155 ? '#0f172a' : '#ffffff';
}

/**
 * Ensures accent-colored text on white backgrounds remains readable
 * even when the user picks a very light accent (e.g. yellow or pale cyan).
 */
export function getReadableAccentTextColor(hexColor) {
  if (typeof hexColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(hexColor)) {
    return '#1e3a8a';
  }
  const r = parseInt(hexColor.slice(1, 3), 16);
  const g = parseInt(hexColor.slice(3, 5), 16);
  const b = parseInt(hexColor.slice(5, 7), 16);
  const yiq = (r * 299 + g * 587 + b * 114) / 1000;
  return yiq >= 150 ? '#334155' : hexColor;
}

export function buildSafeFilename(docNumber, docMode) {
  const fallback = docMode === 'estimate' ? 'estimate' : 'invoice';
  const cleaned = String(docNumber || fallback)
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${cleaned || fallback}.json`;
}

/**
 * Builds a clean, filename-safe document title used by browser Print -> Save as PDF.
 */
export function buildSafePdfTitle(docNumber, clientName, docMode) {
  const cleanPart = (val) =>
    String(val || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40);

  const fallback = docMode === 'estimate' ? 'Estimate' : 'Invoice';
  const num = cleanPart(docNumber) || fallback;
  const client = cleanPart(clientName);
  return client ? `${num}_${client}` : num;
}
