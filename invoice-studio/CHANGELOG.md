# Changelog

All notable changes to **NKM ESNT — Invoice & Estimate Studio** are documented here.

## v1.1.0 — 2026-12-31
### Added
- **Smart PDF Filename on Print:** Browser **Save as PDF** now suggests `<DocNumber>_<ClientName>` (e.g. `INV-2027-042_Sahyadri-Digital-Works-Pvt-Ltd`) and automatically restores the page title afterward.
- **`Next #` Auto-Increment Helper:** One-click button beside Document Number increments trailing digits while preserving zero-padding (`INV-2027-042` → `INV-2027-043`) and refreshes Issue Date to today and Due / Valid Until date to +14 days.
- **Launch Kit (`LAUNCH.md`):** Ready-to-share launch copy and feedback tracker for global & Nashik rollout.

## v1.0.0 — 2026-12-31
### Added
- Initial public release deployed to GitHub Pages: https://ujjwaln100.github.io/NKM_ESNT/invoice-studio/
- Invoice & Estimate modes with dynamic labels and `INV-` / `EST-` prefix swapping.
- Global currency support (`USD`, `INR` lakh/crore grouping, `EUR`, `GBP`) via `Intl.NumberFormat`.
- Optional Indian **CGST + SGST (50/50)** split with exact integer-paisa rounding.
- Live A4 preview, dedicated `@media print` stylesheet, Zero-XSS DOM rendering, `schemaVersion: 1` `localStorage` auto-save, validated JSON backup export/import, and automatic accent text contrast adjustment.
