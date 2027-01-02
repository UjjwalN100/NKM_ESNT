# NKM Drop — System Design & Architecture

| Field | Value |
|-------|-------|
| **Project Name** | NKM Drop |
| **Document ID** | `NKM-DROP-SDD-001` |
| **SDLC Phase** | Phase 2: System Design |
| **Version / Status** | v1.2 — Bidirectional two-way rooms with `transferId` & tie-breaker |
| **Related Document** | [`01_SRS.md`](./01_SRS.md) |
| **Date** | 2027-01-01 |

---

## 1. Recommended Tech Stack (\$0 Budget)

**Primary Choice:** **Vanilla HTML5 + CSS3 + ES Modules (Frontend)** + **WebRTC DataChannel (P2P Transport)** + **Lightweight Signaling Adapter (`[TBD — CEO Decision]`)** hosted on **GitHub Pages**.

| Layer | Technology | 1-Line Reason |
|-------|------------|---------------|
| **Frontend UI** | Vanilla HTML5 / CSS3 / ES Modules | Zero build step, instant load, readable for a solo learner, consistent with Invoice & Estimate Studio. |
| **P2P Transport** | Native Browser `RTCPeerConnection` + `RTCDataChannel` | Built-in **DTLS/SCTP** encryption, direct device-to-device streaming, zero server storage cost. |
| **NAT Traversal** | Free Public STUN servers (e.g. `stun:stun.l.google.com:19302`) | Helps peers discover public IP/port on ~80–85% of networks at \$0 cost. |
| **Signaling** | `[TBD — CEO Decision]` (Option A: **PeerJS Cloud** free public signaling; Option B: **Self-hosted tiny WebSocket server** on free tier) | Exchanges only tiny SDP/ICE handshake metadata; never sees file bytes. Abstracted in `js/signaling.js`. |
| **Hosting** | GitHub Pages (`/NKM_ESNT/drop/`) | \$0, HTTPS enforced (required by WebRTC), relative `./` paths, already configured for `UjjwalN100/NKM_ESNT`. |
| **Integrity / Crypto** | Native Web Crypto API (`crypto.getRandomValues`, optional `SHA-256`) | Built into browsers, zero dependencies, secure pairing code generation. |

### Rejected Alternatives
- **Cloud Storage Relay (Firebase Storage / AWS S3 / Supabase Storage):** Rejected — stores user files on third-party servers (violates privacy-first promise) and risks free-tier quota exhaustion or surprise bills.
- **React + Vite + Tailwind:** Rejected for v1 — adds build tooling overhead without enough UI complexity to justify it yet.
- **Socket.IO File Streaming Through Backend Server:** Rejected — free-tier servers throttle bandwidth, sleep on idle, and would see every user file byte.
- **WebTorrent / Full Mesh Libraries:** Rejected — heavier bundles and overkill for simple 1-to-1 browser drops.

---

## 2. System Architecture Diagram

```mermaid
flowchart LR
    subgraph SenderDevice["Sender Device (Browser)"]
        SUI["UI Layer (index.html / ui.js)"]
        ST["Transfer Engine (transfer.js)"]
        SS["Signaling Adapter (signaling.js)"]
        SUI --> ST
        SUI --> SS
    end

    subgraph ReceiverDevice["Receiver Device (Browser)"]
        RUI["UI Layer (index.html / ui.js)"]
        RT["Transfer Engine (transfer.js)"]
        RS["Signaling Adapter (signaling.js)"]
        RUI --> RT
        RUI --> RS
    end

    subgraph FreeInfra["$0 External Helpers (Handshake Only)"]
        SIG["Signaling Server (WSS — SDP & ICE Only)"]
        STUN["Public STUN Server (IP / Port Discovery)"]
    end

    SS <-->|"WSS Handshake Metadata Only"| SIG
    RS <-->|"WSS Handshake Metadata Only"| SIG
    ST -.->|"ICE Candidate Discovery"| STUN
    RT -.->|"ICE Candidate Discovery"| STUN

    ST <==>|"Direct WebRTC DataChannel (DTLS Encrypted File Chunks)"| RT
```

**Key Architectural Rule:** Once the handshake completes, **all file chunks and text snippets travel directly between Sender and Receiver**. The signaling server never receives file contents.

---

## 3. Primary Sequence / Data Flow Diagram

```mermaid
sequenceDiagram
    actor Sender
    participant SApp as Sender Browser
    participant Sig as Signaling Server (WSS)
    participant RApp as Receiver Browser
    actor Receiver

    Note over SApp,RApp: Happy Path — Pairing & File Drop
    Sender->>SApp: Click "Send" & create pairing code
    SApp->>Sig: Register room code (e.g. K7M4P2)
    Sender-->>Receiver: Share 6-char code or ?room=K7M4P2 link
    Receiver->>RApp: Enter code / open link
    RApp->>Sig: Join room K7M4P2
    Sig-->>SApp: Exchange SDP Offer / Answer & ICE candidates
    Sig-->>RApp: Exchange SDP Offer / Answer & ICE candidates
    SApp->>RApp: Direct WebRTC DataChannel Open (DTLS Encrypted)

    Sender->>SApp: Select file (e.g. report.pdf, 4.2 MB)
    SApp->>RApp: Send JSON metadata (name, size, mime, id)
    RApp-->>Receiver: Show Accept / Decline prompt
    Receiver->>RApp: Click "Accept"
    RApp->>SApp: Send control message { type: "accept" }

    loop Chunked Streaming (64 KB chunks with backpressure)
        SApp->>RApp: Send binary ArrayBuffer chunk
        SApp-->>Sender: Update sent progress (%)
        RApp-->>Receiver: Update received progress (%)
    end

    SApp->>RApp: Send control message { type: "done", totalBytes }
    RApp-->>Receiver: Verify byte count & show "Save File" button

    Note over SApp,RApp: Error / Disconnect Path
    alt NAT / Firewall Block or Peer Disconnects
        SApp-xRApp: ICE failed / DataChannel closed
        SApp-->>Sender: Clear buffers, show retry + network tip
        RApp-->>Receiver: Clear partial chunks, show reconnect prompt
    else Receiver Declines
        Receiver->>RApp: Click "Decline"
        RApp->>SApp: Send control message { type: "decline" }
        SApp-->>Sender: Reset drop zone without sending file bytes
    end
```

---

## 4. Security & Privacy Design

### 4.1 Data Movement & Trust Boundaries

| Data Element | Touches Signaling Server? | Touches GitHub Pages? | Stored After Tab Closes? |
|--------------|---------------------------|------------------------|--------------------------|
| App HTML/CSS/JS | No | Yes (static files) | Browser HTTP cache |
| 6-char room code | Yes (ephemeral) | No | No |
| SDP / ICE network candidates | Yes (ephemeral handshake) | No | No |
| File metadata (`name`, `size`, `mime`) | **No** (sent over DataChannel) | No | No |
| File binary bytes / text snippet | **No** (direct P2P DTLS) | No | Only if Receiver clicks Save |

### 4.2 Threat Model & Mitigations
- **Zero-XSS (`security.js` / `ui.js`):** All peer-supplied strings (filenames, MIME labels, text notes, error strings) are inserted strictly via `textContent` / `createTextNode`. Zero `innerHTML`.
- **Malicious Filename Sanitization:** Strip control chars, path traversal (`../`, `\\`), and reserved Windows/macOS characters; cap display/download length (e.g., `120` chars).
- **No Inline Code Execution:** Received files (including `.html`, `.svg`, `.js`) are **never** rendered inside an `<iframe>` or `<img>` automatically; they are only offered as a download Blob (`download` attribute).
- **Protocol Message Validation:** Every JSON control message received on the DataChannel is validated (known `type`, finite non-negative `size`, string bounds) before acting.
- **Explicit Consent Gate:** No binary chunk is transmitted until the Receiver explicitly sends `{ type: "accept" }`.
- **Memory & Object URL Hygiene:** Clear received chunk arrays on cancel, error, or reset; call `URL.revokeObjectURL()` after download/cleanup.
- **Optional Extra E2E Layer:** WebRTC already enforces DTLS encryption in transit. An optional user-entered passphrase (AES-GCM via Web Crypto) is marked `[TBD — CEO Decision]`.

---

## 5. Core UI Wireframes & Screen States

Monochrome NKM visual identity (`#07080A` dark surface / `#F3F5F8` crisp foreground + subtle mint `#2BD999` status accent matching the NKM logo).

### Desktop Layout (Centered Single-Card Studio)
```text
+-------------------------------------------------------------------+
| [N] NKM Drop · P2P File Transfer                 [Privacy Badge]  |
+-------------------------------------------------------------------+
|                                                                   |
|        [   Send   ]            [   Receive   ]                    |
|                                                                   |
|  (Active Mode Card — changes cleanly per screen state below)      |
|                                                                   |
+-------------------------------------------------------------------+
| Zero uploads · DTLS encrypted · Keep tab open during transfer     |
| Built by NKM ESNT · Feedback (GitHub Issues)                      |
+-------------------------------------------------------------------+
```

### Key Screen States

| State | Primary Elements Shown | User Actions |
|-------|------------------------|--------------|
| **1. Idle (Home)** | Role toggle (**Send** / **Receive**), concise 1-line privacy pitch | Pick **Send** or **Receive** |
| **2. Sender Waiting** | Large 6-char pairing code (`K7M4P2`), **Copy Link** button, optional QR code `[TBD]`, animated waiting status | Copy code/link, Cancel |
| **3. Receiver Join** | 6-char code input box, **Connect** button, inline error area | Enter code, Connect |
| **4. Connected (Sender)** | Green `Connected` badge, drag-and-drop file zone, optional text box `[TBD]` | Choose file(s), Disconnect |
| **5. Receiver Consent** | Incoming file card (sanitized name, size, type), safety note | **Accept** / **Decline** |
| **6. Transferring** | Progress bar (`%`), bytes (`1.8 MB / 4.2 MB`), status ("Keep tab open") | **Cancel Transfer** |
| **7. Completed** | Success state, byte verification badge; Receiver gets **Save File** button | **Save File**, **Send Another**, **Disconnect** |
| **8. Error / Disconnected** | Plain-language reason (e.g., firewall block, peer left, file too large) | **Try Again / New Code** |

---

## 6. Edge-Case & Error Handling Strategy

| Scenario | Detection | Behavior |
|----------|-----------|----------|
| **Invalid / expired room code** | Signaling `peer-unavailable` / join timeout (15s) | Show inline message: *"Code not found or expired. Check the code and try again."* |
| **Strict NAT / Firewall blocks P2P** | `iceConnectionState === 'failed'` or connect timeout (20s) | Explain that both networks may block direct P2P; suggest trying mobile hotspot / another Wi-Fi. Offer **Retry**. |
| **Peer closes tab mid-transfer** | `dataChannel.onclose` / `iceConnectionState === 'disconnected'` | Abort loop, discard partial chunks, free memory, notify remaining peer cleanly. |
| **Channel backpressure / slow Wi-Fi** | `dataChannel.bufferedAmount > HIGH_WATER_MARK` (e.g. `1 MB`) | Pause chunk loop and wait for `bufferedamountlow` event before sending next `64 KB` chunk. |
| **Truncated transfer** | `receivedBytes !== declaredSize` | Refuse to offer broken file as valid; show error and prompt re-send. |
| **Oversized file selected** | `file.size > MAX_FILE_SIZE` | Block before sending and display clear size limit guidance (`100 MB` hard cap; `50 MB` soft warning). |
| **Multi-file queue & batch consent (v1.1)** | Sequential sender queue (`QUEUED → HASHING → AWAITING_CONSENT → SENDING → SENT / DECLINED / FAILED / CANCELLED`) | Dropping files mid-transfer appends to queue. Decline/SHA-256 failure advances to next queued file; peer disconnect marks remaining items `FAILED`. Optional receiver **Accept all from this batch** carries `batchId` + `batchCount` + `batchTotalBytes`, auto-resets after batch completion, and still enforces the `100 MB` per-file hard limit. |
| **Mobile RAM guard (v1.1)** | Total unsaved verified Blob bytes `>= 150 MB` | Show non-blocking memory warning reminding the receiver to save & dismiss older entries. `URL.revokeObjectURL()` fires on `Dismiss`, `Clear All`, session reset, and `beforeunload`. |
| **Bidirectional full-duplex serialization (v1.2)** | Unique `transferId` on every `file-offer`, `file-accept`, `file-decline`, `cancel`, `done`, and `busy` message | Only one active file transfer runs at a time so binary chunks never collide. Mismatched/stale `transferId` messages and stray chunks are ignored. Simultaneous offers resolve deterministically: **room host goes first**; joiner politely yields back to `Queued` and auto-sends once the host transfer finishes. Text/link snippets remain instant and unblocked during file transfers. |
| **Auto-resume after mobile backgrounding (v1.3.2)** | Tab-scoped `sessionStorage` (`{ roomCode, isHost }`) + `visibilitychange` / `pageshow` / `online` wake hooks + `session-leave` control packet | If the phone freezes/drops while in Gallery, the host keeps the room open for **3 minutes** (`Peer paused — waiting to resume…`) and replaces stale `DataConnection`s cleanly. The joiner auto-retries with bounded backoff (`600, 1200, 2500, 4000, 6000 ms`, 5 attempts) before showing `Retry Resume`. Completed **Received Files** & thumbnails remain untouched; mid-flight transfers are marked `Interrupted / Failed` and partial chunks discarded. Clicking **Leave Room** sends `session-leave` for instant teardown on both peers. |
| **Throughput & large-file tuning (v1.3.3)** | `4 MB` / `1 MB` watermarks, dynamic `computeSafeChunkSize(sctp.maxMessageSize)` (`75%` headroom, `16–128 KB`, `64 KB` fallback), `2 MB` bounded read-ahead window, `100 ms` / `1%` UI throttle | Eliminates per-chunk disk/IPC stalls without spiking mobile RAM; PeerJS `raw` mode avoids BinaryPack overhead; cancel/disconnect immediately unblocks pending `bufferedAmount` waits; moving-window `MB/s` + ETA and separate `"Verifying SHA-256…"` frame keep progress crisp and measurable. |
| **Malformed control message** | `try/catch` around `JSON.parse` + schema check | Ignore unsafe packet cleanly; log minimal non-PII diagnostic warning. |

---

## 7. Proposed Folder Structure (`NKM_ESNT/drop/`)

```text
drop/
├── docs/
│   ├── 01_SRS.md           # Phase 1: Planning & Requirements
│   └── 02_System_Design.md # Phase 2: System Design & Architecture
├── assets/
│   ├── favicon.svg         # Shared NKM mark (mint diagonal slash)
│   └── nkm-logo.png        # Header brand logo
├── css/
│   └── styles.css          # Monochrome NKM theme, responsive mobile/desktop layout
├── js/
│   ├── app.js              # Screen state controller & event wiring
│   ├── state.js            # Connection/transfer state machine & constants
│   ├── signaling.js        # Swappable signaling adapter (WSS / PeerJS)
│   ├── transfer.js         # Chunked WebRTC DataChannel sender/receiver + backpressure
│   ├── security.js         # Pairing code gen, filename & protocol message sanitizers
│   └── ui.js               # Zero-XSS DOM rendering helpers
├── index.html              # Semantic single-page UI (relative ./ paths)
├── README.md               # Overview, architecture summary, local run, deploy
└── LICENSE                 # MIT License
```

*(Note: No application code files exist yet—they will be created only after CEO approval unlocks Phase 3.)*
