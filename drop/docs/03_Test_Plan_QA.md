# NKM Drop — Phase 4: Test Plan & QA Checklist

| Field | Value |
|-------|-------|
| **Project** | NKM Drop (`NKM_ESNT/drop/`) |
| **Document ID** | `NKM-DROP-QA-001` |
| **SDLC Phase** | Phase 4: Testing & QA |
| **Status** | Ready for manual browser testing |

---

## 1. Local Test Setup

Serve `NKM_ESNT/drop/` over `http://localhost` (Web Crypto `crypto.subtle` requires `https://` or `localhost`, not `file://`):

```powershell
cd NKM_ESNT/drop
python -m http.server 8080
```

Open `http://localhost:8080` in **two separate browser tabs or devices** (e.g., Chrome + Edge, or Laptop + Phone on same Wi-Fi).

---

## 2. Functional & Security QA Checklist

| ID | Test Case | Steps | Expected Result | Status |
|----|-----------|-------|-----------------|--------|
| `QA-01` | **Pairing via 6-char Code** | Tab A clicks **Send** → Tab B clicks **Receive**, types code → **Connect to Peer**. | Both tabs show mint **`Connected`** badge and matching room code. | [ ] |
| `QA-02` | **Pairing via Share Link** | Tab A clicks **Copy Link** → open `?room=CODE` in Tab B. | Tab B auto-joins and connects without typing the code. | [ ] |
| `QA-03` | **Subpath-Safe QR Code** | Scan QR code shown on Tab A with phone camera (or inspect decoded URL). | URL uses current origin + path + `?room=CODE` (works on both `localhost` and `/NKM_ESNT/drop/`). | [ ] |
| `QA-04` | **Small File + Consent + SHA-256 Match** | Sender drops a `100 KB`–`2 MB` file → Receiver sees name/size/MIME → clicks **Accept & Receive**. | Progress bar reaches `100%`, mint **`Verified (SHA-256)`** badge appears, **Save File** downloads intact file. | [ ] |
| `QA-05` | **Decline File Offer** | Sender offers a file → Receiver clicks **Decline**. | Zero file bytes sent; both tabs reset cleanly to drop zone. | [ ] |
| `QA-06` | **50 MB Soft Warning** | Sender selects a file between `50 MB` and `100 MB`. | Amber warning box appears with **Proceed Anyway** and **Cancel** buttons; proceeding completes without freezing. | [ ] |
| `QA-07` | **100 MB Hard Limit Block** | Sender selects a file `> 100 MB`. | Blocked immediately with clear error banner; transfer does not start. | [ ] |
| `QA-08` | **SHA-256 Mismatch Handling** | (Simulated in automated test / DevTools) Alter expected hash or truncate bytes. | Displays **`Integrity Failed / Mismatch`** warning; **Save File** button stays hidden (no corrupted download). | [ ] |
| `QA-09` | **Text / Link Snippet Drop + XSS** | Send `<img src=x onerror=alert(1)>` and `javascript:alert(1)` and `https://github.com/UjjwalN100/NKM_ESNT`. | `<img...>` and `javascript:` render as plain text (no popup, not clickable). `https://...` renders as clickable safe link (`target="_blank" rel="noopener noreferrer"`). | [ ] |
| `QA-10` | **Malicious Filename Sanitization** | Offer a file named `../../<script>.txt`. | Displayed safely as plain text and sanitized on download (no path traversal or XSS). | [ ] |
| `QA-11` | **Cancel Mid-Transfer** | Start sending a `20–50 MB` file → click **Cancel Transfer** midway. | Transfer stops immediately, memory clears, both peers reset cleanly. | [ ] |
| `QA-12` | **Disconnect Recovery** | Close Tab A while connected or transferring. | Tab B shows **Connection Lost** recovery card with **Start Over** button and zero uncaught console errors. | [ ] |
| `QA-13` | **Invalid Room Code** | Tab B enters `ZZZZZZ` and clicks **Connect to Peer**. | Shows clear *"Code not found or sender already left"* error and **Start Over**. | [ ] |
| `QA-14` | **Desktop & Mobile Responsive** | Check at `1440×900` and `390×844` (DevTools or real phone). | Sky Blue `#38BDF8` accent has dark `#07080A` readable text; mint `#2BD999` used only for Connected/Verified; no horizontal overflow. | [ ] |
| `QA-15` | **Offline / Broker Unavailable** | Disable network / block `unpkg.com` in DevTools → reload and click **Send**. | Clear plain-language error shown instead of blank screen or uncaught exception. | [ ] |
| `QA-16` | **Multi-File Queue & Append-While-Sending (v1.1)** | Select/drop 3 files together, then drop a 4th while file #1 is sending. | Files send strictly sequentially (`Queued → Awaiting Consent → Sending % → Sent`); file #4 appends cleanly without overwriting active transfer. | [ ] |
| `QA-17` | **Remove Queued Item & Resilience (v1.1)** | Remove a `Queued` item before it sends; decline one file in a batch. | Removed item disappears cleanly; declined file shows `Declined` and queue advances automatically to the next file. | [ ] |
| `QA-18` | **Batch Accept & Auto-Reset (v1.1)** | Send a 3-file batch → Receiver clicks **Accept all 3 files (size)**. Then send a new standalone file. | First 3 files auto-accept sequentially (still enforcing `100 MB` per-file limit). Next standalone file prompts for consent again. | [ ] |
| `QA-19` | **Received Files List & Dismiss Cleanup (v1.1)** | Receive 2+ files, click **Dismiss** on one, then **Clear All** (with confirm). | Nothing overwrites prior files; corrupt/mismatch entries have no **Save File** button; dismissed/cleared items disappear and Object URLs are revoked. | [ ] |
| `QA-20` | **150 MB Mobile RAM Warning (v1.1)** | Receive unsaved verified files totaling `>= 150 MB` (e.g., two `80 MB` files). | Non-blocking amber memory warning appears reminding the user to save & dismiss older files; disappears once total drops below `150 MB`. | [ ] |
| `QA-21` | **Two-Way Room `A → B` then `B → A` (v1.2)** | Create Room on Laptop, join on Phone. Send a file Laptop → Phone, then immediately send a file Phone → Laptop in the same session. | Both devices show identical `Send` + `Incoming & Received` workspace; no re-pairing needed; direction pill flips cleanly (`Sending…` / `Receiving…` → hidden). | [ ] |
| `QA-22` | **Simultaneous Drop Tie-Breaker (v1.2)** | Drop a file on both Laptop and Phone at the same time while idle. | No deadlock or mixed chunks: Host's transfer proceeds first, Joiner's file waits as `Queued`, and auto-sends once Host finishes. | [ ] |
| `QA-23` | **Instant Snippet During File Transfer (v1.2)** | Send a text/link snippet while a file transfer is queued or streaming. | Snippet delivers and renders immediately without interrupting or corrupting the active file transfer. | [ ] |
| `QA-24` | **Safe Raster Thumbnail Preview (v1.3)** | Receive a valid PNG, JPEG, WebP, or GIF image (`<= 25 MB`). | Crisp `56×56` lazy thumbnail appears after SHA-256 passes; click/Enter expands inline, `Escape` or click collapses. | [ ] |
| `QA-25` | **SVG / HTML / PDF Blocked from Preview (v1.3)** | Receive an `.svg`, `.html`, or `.pdf` file. | Shows filename + `Verified (SHA-256)` + `Save File`, with **NO** thumbnail preview. | [ ] |
| `QA-26` | **Spoofed SVG Labeled `image/png` Blocked (v1.3)** | Send SVG XML bytes declared with MIME `image/png`. | Magic-byte check rejects preview (`previewMime === ''`); no thumbnail rendered. | [ ] |
| `QA-27` | **25 MB Preview RAM Guard (v1.3)** | Receive a valid PNG/JPG larger than `25 MB`. | Auto-preview skipped; filename, `Verified (SHA-256)`, and `Save File` still work normally. | [ ] |
| `QA-28` | **60s Idle + Screen Lock Recovery (v1.3.1)** | Pair Laptop ↔ Phone → wait 60s idle (or lock phone briefly / open Gallery picker) → unlock & return. | Stays `Connected` via Wake Lock + 5s heartbeat + 35s ICE grace window (amber `"Connection paused / Reconnecting…"` if transient blip). If grace expires, **`Reconnect to Room`** resumes the same room code in one tap. | [ ] |
| `QA-29` | **Gallery Switch Auto-Resume (v1.3.2)** | Pair Laptop ↔ Phone → switch Phone to Gallery for ~20–30s → return to browser. | Phone auto-resumes with amber `"Resuming connection…"` (up to 5 bounded retries) and snaps back to mint `Connected` with **no QR re-scan**. Host holds the room open up to 3 minutes. | [ ] |
| `QA-30` | **Received Files Preserved on Resume (v1.3.2)** | Receive 1–2 photos with thumbnails → pause/resume connection. | Already-completed Received Files and thumbnails stay intact; any *mid-flight* transfer is marked `Interrupted / Failed` with partial data discarded. | [ ] |
| `QA-31` | **Explicit `Leave Room` & `session-leave` (v1.3.2)** | Click **Leave Room** on either device. | Other peer ends immediately (zero 3-minute wait), `sessionStorage` is cleared, and `ObjectURL`s are revoked. | [ ] |
| `QA-32` | **Large File Speed & ETA (v1.3.3)** | Transfer a `25–50 MB` file on Laptop ↔ Phone over same Wi-Fi. | Smooth `MB/s` + ETA displayed, UI stays responsive, and `"Verifying SHA-256…"` appears cleanly as a separate phase before the mint `Verified` badge. | [ ] |

---

## 3. Automated Pre-QA Checks (Phase 3 Exit)
- `node --check` passed on all 6 JS modules (`app.js`, `security.js`, `signaling.js`, `state.js`, `transfer.js`, `ui.js`).
- Zero `innerHTML`, `outerHTML`, or `document.write` across all JS files.
- Unit checks passed for `generatePairingCode`, `sanitizeFileName`, `computeSha256Hex`, `isSafeHttpUrl`, `buildPairingUrl`, and `validateControlMessage`.
