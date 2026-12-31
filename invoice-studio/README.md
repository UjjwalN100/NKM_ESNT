# NKM ESNT — Invoice & Estimate Studio

A fast, **privacy-first**, zero-login web app for creating clean, watermark-free **A4 PDF invoices and estimates** in under 60 seconds. Everything runs directly in the browser—no accounts, no backend, and zero client data leaves your device.

**Live App:** https://ujjwaln100.github.io/NKM_ESNT/invoice-studio/

Part of **NKM ESNT** (Essential Tools division of NKM).

---

## Key Features (v1)

- **Invoice & Estimate Modes:** Toggle dynamically between *Invoice* (`INV-`, *Due Date*) and *Estimate / Quote* (`EST-`, *Valid Until*).
- **Global Currencies:** Proper `Intl.NumberFormat` formatting for **USD ($)**, **INR (₹)** with Indian lakh/crore grouping, **EUR (€)**, and **GBP (£)**.
- **Indian GST Split (Optional):** Configurable single tax rate (`Tax`, `GST`, `VAT`, `Sales Tax`) plus a **CGST + SGST (50/50)** toggle with exact integer-paisa rounding so `CGST + SGST` always equals total tax.
- **Live Split Preview:** Form editor on the left, accurate A4 preview on the right; stacks cleanly on mobile.
- **Dynamic Line Items:** Add, edit, and remove items with automatic line totals and guards against negative, empty, or `NaN` values.
- **Discount & Tax Order:** Applies discount (%) before tax (%) and rounds cleanly to 2 decimal places.
- **Custom Branding & Notes:** Accent color picker with automatic contrast adjustment, payment details (UPI / Bank / PayPal / Wise), and notes/terms.
- **Local-First Persistence & Drafts History:** Auto-saves active draft plus multiple saved invoices/estimates in `localStorage` under a versioned schema (`schemaVersion: 2`, auto-migrates v1 drafts) with duplicate, delete, corrupted-entry recovery, and `QuotaExceededError` protection.
- **Logo Upload & Signature Line:** Client-side **PNG/JPEG/WebP** logo upload (auto-resized via `<canvas>`, SVG blocked for XSS safety) and an optional **Authorized By / Signature** line.
- **SEO & Social Sharing Ready:** Monochrome NKM favicon, canonical/Open Graph/Twitter Card metadata, accessible below-the-fold FAQ, and feedback link via GitHub Issues (all hidden in print).
- **Backup & Utilities:** Load sample INR GST invoice, export/import validated JSON backups, and reset with confirmation.
- **Print-Ready A4 PDF:** Dedicated `@media print` stylesheet (`@page` A4 portrait, clean margins, preserved colors, repeating table headers for multi-page invoices, no UI clutter or watermarks).

---

## Tech Stack

- **HTML5** — Semantic form controls & accessible labels
- **CSS3** — CSS custom properties, responsive Grid layout, dedicated `@media print` stylesheet
- **Vanilla JavaScript (ES Modules)** — Zero runtime dependencies, zero build step
- **Storage** — Browser `localStorage` + JSON import/export

---

## Security & Reliability

- **Zero-XSS:** All user input is rendered via `createElement`, `createTextNode`, and `textContent`—never `innerHTML`.
- **Safe Selectors & IDs:** Item IDs from imported JSON are validated against `/^[a-zA-Z0-9_-]{1,80}$/` and matched via `dataset` rather than raw CSS selector strings.
- **Schema Validation:** Imported JSON and stored drafts pass through `sanitizeState()` and strict `schemaVersion` checks before updating state.
- **Exact Minor-Unit Math:** Calculations run in integer cents/paise to eliminate floating-point drift.

---

## Project Structure

```text
invoice-studio/
├── index.html          # Semantic form & live A4 preview shell
├── assets/
│   ├── favicon.svg     # Monochrome NKM vector favicon
│   ├── favicon.png     # 192×192 PNG / Apple touch icon
│   └── og-card.png     # 1200×630 Open Graph / Twitter share card
├── css/
│   ├── styles.css      # App layout, theme tokens, responsive split view
│   └── print.css       # @page A4 & print-only rules
├── js/
│   ├── app.js          # Event wiring, auto-save, drafts & toolbar actions
│   ├── state.js        # schemaVersion: 2, v1 migration & sanitization
│   ├── calc.js         # Pure integer minor-unit math engine
│   ├── format.js       # Intl.NumberFormat, dates, contrast, PDF title helpers
│   ├── storage.js      # Safe localStorage, drafts history & JSON import/export
│   ├── logo.js         # Local PNG/JPEG/WebP logo validation & canvas compression
│   ├── render.js       # Zero-XSS DOM renderer for editor, drafts & preview
│   └── sample-data.js  # Sample INR invoice preset (18% GST split)
├── .gitignore
├── LICENSE             # MIT
└── README.md
```

---

## Run Locally

Because the app uses native ES modules (`type="module"`), serve the folder over HTTP instead of opening `index.html` directly via `file://`.

```bash
cd invoice-studio
python -m http.server 8000
```

Then open `http://localhost:8000` in your browser. (You can also use the **Live Server** extension in VS Code.)

---

## Deploy to GitHub Pages

All asset paths are relative (`./`), so the app works cleanly on a GitHub Pages subpath without any build step:

1. Push this folder (or the `NKM_ESNT` repo) to GitHub.
2. Open **Repository → Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **Deploy from a branch**.
4. Choose your branch (e.g. `main`) and folder (`/ (root)`), then click **Save**.
5. Open the published URL:
   - Single-tool repo: `https://<username>.github.io/<repo>/`
   - Monorepo (`NKM_ESNT/invoice-studio/`): `https://<username>.github.io/<repo>/invoice-studio/`

---

## Roadmap (Future Phase 2 — Out of Scope for v1)

- Pro template packs (multiple layouts, logo upload, custom fonts)
- Optional white-label / commercial bundle

---

## License

[MIT](./LICENSE) © 2027 NKM ESNT
