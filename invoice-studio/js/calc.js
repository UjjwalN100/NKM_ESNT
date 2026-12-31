/**
 * Pure financial calculation engine using minor-unit (cent/paisa) integer math
 * to prevent floating-point drift and guarantee exact CGST + SGST splits.
 */

export function toSafeNonNegative(value) {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return n;
}

export function clampPercent(value) {
  const n = toSafeNonNegative(value);
  return Math.min(100, n);
}

/**
 * Converts a non-negative amount into rounded integer minor units (e.g. cents / paise).
 * Adding a tiny epsilon prevents binary float artifacts like 1.005 * 100 = 100.49999999999999.
 */
export function toCents(amount) {
  const safe = toSafeNonNegative(amount);
  return Math.round((safe + 1e-9) * 100);
}

export function fromCents(cents) {
  return cents / 100;
}

export function calculateLineTotal(item) {
  const qty = toSafeNonNegative(item?.quantity);
  const rate = toSafeNonNegative(item?.rate);
  return fromCents(toCents(qty * rate));
}

export function calculateTotals(state) {
  const items = Array.isArray(state?.items) ? state.items : [];

  let subtotalCents = 0;
  const lineTotals = items.map((item) => {
    const qty = toSafeNonNegative(item?.quantity);
    const rate = toSafeNonNegative(item?.rate);
    const cents = toCents(qty * rate);
    subtotalCents += cents;
    return fromCents(cents);
  });

  // Calculation order: discount is applied to subtotal BEFORE tax.
  const discountPercent = clampPercent(state?.discountPercent);
  const discountCents = toCents(fromCents(subtotalCents) * (discountPercent / 100));
  const taxableCents = Math.max(0, subtotalCents - discountCents);

  const taxPercent = clampPercent(state?.taxPercent);
  const taxCents = toCents(fromCents(taxableCents) * (taxPercent / 100));

  // Exact 50/50 split: remainder cent/paisa goes to SGST so CGST + SGST === total tax always.
  const cgstCents = Math.floor(taxCents / 2);
  const sgstCents = taxCents - cgstCents;
  const halfTaxPercent = Number((taxPercent / 2).toFixed(4));

  const totalCents = taxableCents + taxCents;

  return {
    lineTotals,
    subtotal: fromCents(subtotalCents),
    discountPercent,
    discountAmount: fromCents(discountCents),
    taxableAmount: fromCents(taxableCents),
    taxPercent,
    halfTaxPercent,
    taxAmount: fromCents(taxCents),
    cgstAmount: fromCents(cgstCents),
    sgstAmount: fromCents(sgstCents),
    total: fromCents(totalCents),
  };
}
