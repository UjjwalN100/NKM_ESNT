# NKM Drop — Software Requirements Specification (SRS)

| Field | Value |
|-------|-------|
| **Project Name** | NKM Drop |
| **Parent / Division** | NKM / NKM ESNT (Essential Tools) |
| **Document ID** | `NKM-DROP-SRS-001` |
| **SDLC Phase** | Phase 1: Planning & Requirements |
| **Version / Status** | v1.2 — Bidirectional two-way rooms implemented |
| **Budget Constraint** | \$0 (free, open-source tools & free-tier infrastructure only) |
| **Target Path** | `NKM_ESNT/drop/` (GitHub Pages subpath: `/NKM_ESNT/drop/`) |
| **Date** | 2027-01-01 |

---

## 1. Introduction

### 1.1 Purpose
This Software Requirements Specification (SRS) defines the functional requirements, non-functional requirements, constraints, risks, and acceptance criteria for **NKM Drop v1 (MVP)**. It serves both as the engineering blueprint for Phase 2–5 execution and as formal Phase 1 documentation for the project.

### 1.2 Problem Statement
Moving a file, photo, or short text snippet between two devices (for example, phone to laptop, friend to friend, or client to freelancer) often forces users into:
- Logging into cloud drives or messaging apps (privacy friction, account clutter).
- Sending files through third-party servers that retain copies or impose aggressive compression.
- Dealing with USB cables or OS-locked tools (e.g., AirDrop limited to Apple devices).

### 1.3 Product Vision
**NKM Drop** is a zero-login, privacy-first, browser-to-browser transfer utility. Users open a link, pair directly using a short code or shareable link/QR code, and stream files directly device-to-device using encrypted peer-to-peer (P2P) WebRTC DataChannels—with **zero file storage on any server**.

### 1.4 Target Users
- **Students & builders:** Quick phone ↔ laptop transfers of PDFs, screenshots, code zips, and notes.
- **Freelancers & solo creators:** Sending drafts or assets directly to clients without uploading to a cloud drive.
- **Everyday users (global, cross-platform):** Anyone transferring between Windows, Android, macOS, iOS, or Linux using only a modern browser.

---

## 2. Scope

### 2.1 In Scope — v1 MVP
- Zero-login, single-page static web application hosted on GitHub Pages (`./` relative paths).
- Direct peer-to-peer (P2P) connection setup via **WebRTC DataChannel** using a lightweight signaling mechanism.
- Pair sender and receiver via a **short room/pairing code** and **shareable direct link** `[TBD — CEO Decision: include QR code in v1?]`.
- Send and receive **files** in chunks with live progress bar, transfer speed, and cancel/reset support.
- Explicit **receiver consent prompt** (file name, type, and size shown before accepting/saving).
- Clear connection state feedback (`Idle`, `Waiting for Peer`, `Connecting`, `Connected`, `Transferring`, `Completed`, `Disconnected / Error`).
- Optional **text snippet / link drop** alongside files `[TBD — CEO Decision]`.

### 2.2 Out of Scope / Future (v2+)
- User accounts, login, contact lists, or persistent cloud history.
- Server-side file storage, offline "drop box" links, or delayed downloads when sender closes tab.
- Multi-peer broadcast rooms (1-to-many or mesh group chat).
- Paid TURN relay clusters or custom dedicated infrastructure.
- Native mobile apps (iOS / Android) or desktop installers.
- Automatic antivirus/malware scanning on a server (incompatible with zero-upload P2P design).

---

## 3. Functional Requirements

Priorities follow MoSCoW:
- **Must:** Required for v1 MVP launch.
- **Should:** High value; include in v1 if effort stays small, otherwise v1.1.
- **Later:** Explicitly deferred to v2+.

| ID | Requirement | Priority | Notes / Status |
|----|-------------|----------|----------------|
| `FR-01` | **Zero-Login Session Start:** User opens the app and can immediately choose **Send** or **Receive** without signup or cookies. | Must | Core product promise |
| `FR-02` | **Pairing Code Generation & Join:** Sender generates a random, human-readable pairing code (e.g. 6 alphanumeric characters) and Receiver enters it to connect. | Must | Avoids ambiguous characters (`0`/`O`, `1`/`I`) |
| `FR-03` | **Shareable Pairing Link:** App provides a one-click copyable URL (`?room=<code>`) so Receiver can join in one tap. | Must | Works seamlessly on mobile |
| `FR-04` | **QR Code Pairing:** Render a scannable QR code on desktop for quick mobile camera pairing. | Should | `[TBD — CEO Decision: include QR lib or defer to v1.1?]` |
| `FR-05` | **File Selection & Multi-File Queue (v1.1):** Sender can pick or drag-and-drop multiple files at once; dropping files while sending appends to the sequential queue without overwriting. Queued items can be removed before sending. | Must | **v1.1 Implemented** |
| `FR-05a` | **Batch Accept Consent (v1.1):** Receiver can accept/decline per file or click **Accept all from this batch** (shows file count + total batch size); auto-resets after batch completes and still enforces the `100 MB` per-file cap. | Must | **v1.1 Implemented** |
| `FR-05c` | **Bidirectional Two-Way Rooms (v1.2):** Both paired devices share a symmetric Connected Workspace (`Send` + `Incoming & Received`) and can send or receive files and snippets in either direction without re-pairing. File transfers serialize with unique `transferId` matching and deterministic host-first tie-breaking. | Must | **v1.2 Implemented** |
| `FR-06` | **Pre-Transfer Metadata & Consent:** Before transferring bytes, Receiver sees file name, sanitized MIME type, and human-readable file size, with **Accept** / **Decline** buttons. | Must | Core safety & UX guardrail |
| `FR-07` | **Chunked Binary Transfer:** Files are split into fixed-size binary chunks (e.g., `64 KB`) and sent over a WebRTC DataChannel with backpressure (`bufferedAmount`) handling. | Must | Prevents tab freeze & channel overflow |
| `FR-08` | **Live Progress & Integrity Check:** Both peers see real-time bytes transferred, percentage, and completion status. Receiver verifies received byte length matches declared size (optional SHA-256 checksum `[TBD — CEO Decision]`). | Must | Basic truncation guard mandatory |
| `FR-09` | **Download Trigger:** Once complete, Receiver gets a clear **Save File** button (using Blob + Object URL, cleanly revoked after download/reset). | Must | Safer than forced auto-download |
| `FR-10` | **Cancel & Disconnect Handling:** Either peer can cancel an active transfer or close the session; UI cleans up buffers and transitions cleanly to a retryable state. | Must | Prevents memory leaks |
| `FR-11` | **Text / Link Snippet Drop:** Allow sending a short plain-text note or URL over the same encrypted DataChannel with a safe copy button. | Should | `[TBD — CEO Decision: include in v1 or v1.1?]` |
| `FR-12` | **Clear Connection Diagnostics:** When P2P fails (timeout, peer left, firewall/NAT block), display plain-language recovery guidance and a **Retry / New Code** action. | Must | Crucial for real-world WebRTC UX |
| `FR-13` | **File Size Guardrail:** Enforce a soft/hard client-side size limit suitable for in-memory Blob assembly (e.g., `100 MB` default warning, hard cap `[TBD — CEO Decision]`). | Must | Prevents browser tab OOM crashes |
| `FR-14` | **Same-Network Auto-Discovery:** Automatically show nearby peers on the same Wi-Fi/LAN without typing a code. | Later | Requires custom signaling server presence rooms |
| `FR-15` | **Folder / Multi-File Zipping:** Send entire directories automatically zipped in-browser. | Later | Deferred to v2 |

---

## 4. Non-Functional Requirements

| ID | Category | Requirement |
|----|----------|-------------|
| `NFR-01` | **Security (Transport)** | All peer-to-peer data transfers MUST use WebRTC's built-in **DTLS + SCTP** encryption in transit. Signaling messages must use `wss://` (TLS). |
| `NFR-02` | **Security (Zero-XSS)** | All peer-supplied strings (file names, MIME labels, text snippets, error messages) MUST be rendered using safe DOM APIs (`textContent` / `createTextNode`)—never `innerHTML`. |
| `NFR-03` | **Security (Malicious Files)** | File names must be sanitized before display and download. No received file is ever executed, previewed inline as HTML/SVG, or auto-opened. |
| `NFR-04` | **Privacy (Zero File Storage)** | Zero file contents or text payloads may touch, pass through, or be stored on any application server during normal P2P operation. |
| `NFR-05` | **Performance** | Initial page load under 200 KB (excluding optional tiny QR library if approved). Chunked sending must use flow control so UI remains responsive during transfers. |
| `NFR-06` | **Cost (\$0 Budget)** | Frontend hosted on free GitHub Pages; signaling uses a \$0 open-source or free-tier option (`[TBD — CEO Decision]`). No paid databases, S3 buckets, or paid TURN servers. |
| `NFR-07` | **Compatibility** | Modern evergreen browsers: Chrome, Edge, Firefox, Safari (desktop & mobile Android/iOS). Relative `./` paths for GitHub Pages subpath hosting. |
| `NFR-08` | **Accessibility & UX** | Semantic HTML, proper `<label>` bindings, keyboard-accessible controls, visible focus states, high-contrast status badges (matching NKM monochrome `#07080A` / `#F3F5F8` identity), and `aria-live` progress updates. |
| `NFR-09` | **Maintainability** | Modular ES Modules (`state`, `signaling`, `transfer`, `ui`, `security`) readable by a solo builder learning in 2027, with zero unnecessary build step for v1. |

---

## 5. Constraints, Risks & Realistic Limitations

| Risk / Limitation | Impact | Mitigation |
|-------------------|--------|------------|
| **Strict Firewalls / Symmetric NAT** (college Wi-Fi, corporate networks, some mobile carriers) | Direct P2P via free STUN fails (~15–20% of connections) without a TURN relay. | Detect ICE connection failure clearly, show plain-language guidance (e.g., try mobile hotspot / different network). Paid TURN is out of scope for \$0 v1 (`[TBD — CEO Decision: optional free-tier TURN later?]`). |
| **Browser Memory (OOM) on Large Files** | Assembling chunks in RAM via `Array<ArrayBuffer>` → `Blob` can crash mobile tabs on huge files (e.g. >200–500 MB). | Enforce a clear file size warning/cap (`[TBD — CEO Decision]`), release chunk arrays immediately after Blob creation or cancel, and revoke Object URLs. |
| **Tab Lifecycle (Mobile Backgrounding)** | Switching apps or locking a phone screen can throttle or drop WebRTC DataChannels. | Display a clear "Keep this tab open during transfer" notice; handle `iceconnectionstatechange` disconnects cleanly. |
| **Free Signaling Server Limits / Cold Starts** | Free public signaling servers may rate-limit or momentarily go down; free-tier hosted signaling (e.g. Render) may sleep after inactivity. | Abstract signaling behind `js/signaling.js` so the backend can be swapped without touching UI or transfer logic. Show clear retry status. |
| **Pairing Code Enumeration / Collisions** | Tiny/predictable room codes could let strangers guess an active room. | Use `crypto.getRandomValues()` for code generation, expire waiting sessions after idle timeout, and require explicit **Accept** consent before sending bytes. |

---

## 6. v1 Acceptance Criteria (Definition of Done)

- [ ] Two separate browsers/devices can pair via **6-character code** and via **shareable link**.
- [ ] Sender selects a file; Receiver sees **name, type, size** and must explicitly click **Accept** before transfer starts.
- [ ] Small (e.g., `100 KB` image) and medium (e.g., `20 MB` PDF/zip) files transfer completely with live progress and exact byte-length match.
- [ ] Cancelling mid-transfer or closing the sender tab cleanly resets the Receiver UI with zero console errors or frozen buttons.
- [ ] Malicious filenames (e.g., `<img src=x onerror=alert(1)>.txt`, `../../evil.exe`) render safely as plain text and download with sanitized names.
- [ ] Zero file bytes are stored on any server; app operates cleanly on **GitHub Pages** subpath `/NKM_ESNT/drop/` at **\$0 cost**.
- [ ] Responsive layout works on desktop (`1440px`) and mobile (`390px`), with clean NKM branding, `README.md`, and `LICENSE`.
