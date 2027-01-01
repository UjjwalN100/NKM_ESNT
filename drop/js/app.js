import { HARD_LIMIT_BYTES, SOFT_WARNING_BYTES, VIEW_STATE } from './state.js';
import {
  buildPairingUrl,
  formatBytes,
  generatePairingCode,
  isWebCryptoAvailable,
  normalizeRoomCode,
  sanitizeFileName,
} from './security.js';
import { SignalingClient } from './signaling.js';
import { TransferEngine } from './transfer.js';
import { createSnippetCard, el, renderQrCode } from './ui.js';

// Views
const views = {
  [VIEW_STATE.IDLE]: document.getElementById('view-idle'),
  [VIEW_STATE.SENDER_WAIT]: document.getElementById('view-sender-wait'),
  [VIEW_STATE.RECEIVER_JOIN]: document.getElementById('view-receiver-join'),
  [VIEW_STATE.CONNECTED]: document.getElementById('view-connected'),
  [VIEW_STATE.ERROR]: document.getElementById('view-error'),
};

// Status & banner
const statusBadge = document.getElementById('status-badge');
const statusText = document.getElementById('status-text');
const banner = document.getElementById('banner');
const bannerText = document.getElementById('banner-text');
const bannerClose = document.getElementById('banner-close');

// Mode / Pairing
const btnModeSend = document.getElementById('btn-mode-send');
const btnModeReceive = document.getElementById('btn-mode-receive');
const pairingCodeEl = document.getElementById('pairing-code');
const btnCopyCode = document.getElementById('btn-copy-code');
const btnCopyLink = document.getElementById('btn-copy-link');
const btnSenderCancel = document.getElementById('btn-sender-cancel');
const qrImage = document.getElementById('qr-image');
const qrFallback = document.getElementById('qr-fallback');

const joinForm = document.getElementById('join-form');
const inputRoomCode = document.getElementById('input-room-code');
const btnReceiverCancel = document.getElementById('btn-receiver-cancel');

// Connected controls
const activeRoomCodeEl = document.getElementById('active-room-code');
const btnDisconnect = document.getElementById('btn-disconnect');
const tabFile = document.getElementById('tab-file');
const tabText = document.getElementById('tab-text');
const panelFile = document.getElementById('panel-file');
const panelText = document.getElementById('panel-text');

// File transfer controls
const dropZone = document.getElementById('drop-zone');
const inputFile = document.getElementById('input-file');
const sizeWarningBox = document.getElementById('size-warning-box');
const sizeWarningText = document.getElementById('size-warning-text');
const btnWarnProceed = document.getElementById('btn-warn-proceed');
const btnWarnCancel = document.getElementById('btn-warn-cancel');

const incomingConsentBox = document.getElementById('incoming-consent-box');
const incomingFileName = document.getElementById('incoming-file-name');
const incomingFileMeta = document.getElementById('incoming-file-meta');
const btnAcceptFile = document.getElementById('btn-accept-file');
const btnDeclineFile = document.getElementById('btn-decline-file');

const transferProgressBox = document.getElementById('transfer-progress-box');
const transferLabel = document.getElementById('transfer-label');
const transferPercent = document.getElementById('transfer-percent');
const progressBarWrap = document.getElementById('progress-bar-wrap');
const progressFill = document.getElementById('progress-fill');
const transferBytes = document.getElementById('transfer-bytes');
const btnCancelTransfer = document.getElementById('btn-cancel-transfer');

const transferResultBox = document.getElementById('transfer-result-box');
const resultBadgeWrap = document.getElementById('result-badge-wrap');
const resultFileName = document.getElementById('result-file-name');
const resultMessage = document.getElementById('result-message');
const resultHash = document.getElementById('result-hash');
const btnSaveFile = document.getElementById('btn-save-file');
const btnResetTransfer = document.getElementById('btn-reset-transfer');

// Text snippet controls
const textForm = document.getElementById('text-form');
const inputSnippet = document.getElementById('input-snippet');
const snippetsWrap = document.getElementById('snippets-wrap');
const snippetsList = document.getElementById('snippets-list');

// Error recovery
const errorMessageEl = document.getElementById('error-message');
const btnErrorRetry = document.getElementById('btn-error-retry');

// App runtime state
let activeRoomCode = '';
let pairingUrl = '';
let pendingWarningFile = null;
let readyDownloadUrl = null;
let readyDownloadName = '';
let idRetryCount = 0;

function showView(viewKey) {
  for (const [key, section] of Object.entries(views)) {
    section.hidden = key !== viewKey;
  }
}

function setStatus(kind, label) {
  statusBadge.className = `status-badge status-${kind}`;
  statusText.textContent = label;
}

function showBanner(msg, isError = false) {
  bannerText.textContent = msg;
  banner.classList.toggle('banner-error', isError);
  banner.hidden = false;
}

function hideBanner() {
  banner.hidden = true;
}

function revokeDownloadUrl() {
  if (readyDownloadUrl) {
    URL.revokeObjectURL(readyDownloadUrl);
    readyDownloadUrl = null;
    readyDownloadName = '';
  }
}

function resetFilePanel() {
  revokeDownloadUrl();
  pendingWarningFile = null;
  dropZone.hidden = false;
  sizeWarningBox.hidden = true;
  incomingConsentBox.hidden = true;
  transferProgressBox.hidden = true;
  transferResultBox.hidden = true;
  btnSaveFile.hidden = true;
  resultHash.hidden = true;
  progressFill.style.width = '0%';
  progressBarWrap.setAttribute('aria-valuenow', '0');
  transferPercent.textContent = '0%';
  inputFile.value = '';
}

function switchSubtab(tab) {
  const isFile = tab === 'file';
  tabFile.classList.toggle('is-active', isFile);
  tabFile.setAttribute('aria-selected', String(isFile));
  tabText.classList.toggle('is-active', !isFile);
  tabText.setAttribute('aria-selected', String(!isFile));
  panelFile.hidden = !isFile;
  panelText.hidden = isFile;
}

function showProgress(direction, name, bytes, total) {
  dropZone.hidden = true;
  sizeWarningBox.hidden = true;
  incomingConsentBox.hidden = true;
  transferResultBox.hidden = true;
  transferProgressBox.hidden = false;

  const pct = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 100;
  transferLabel.textContent = `${direction === 'send' ? 'Sending' : 'Receiving'} ${name}`;
  transferPercent.textContent = `${pct}%`;
  progressFill.style.width = `${pct}%`;
  progressBarWrap.setAttribute('aria-valuenow', String(pct));
  transferBytes.textContent = `${formatBytes(bytes)} / ${formatBytes(total)}`;
}

function showResult({ verified, fileName, message, hashText = '', allowSave = false }) {
  dropZone.hidden = true;
  sizeWarningBox.hidden = true;
  incomingConsentBox.hidden = true;
  transferProgressBox.hidden = true;
  transferResultBox.hidden = false;

  const badge = el('span', {
    className: verified ? 'verify-badge verify-ok' : 'verify-badge verify-fail',
    text: verified ? 'Verified (SHA-256)' : 'Integrity Failed / Mismatch',
  });
  resultBadgeWrap.replaceChildren(badge);
  resultFileName.textContent = fileName;
  resultMessage.textContent = message;

  if (hashText) {
    resultHash.textContent = `SHA-256: ${hashText}`;
    resultHash.hidden = false;
  } else {
    resultHash.hidden = true;
  }

  btnSaveFile.hidden = !allowSave;
}

function appendSnippet(direction, text) {
  const timestamp = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date());

  const card = createSnippetCard({
    direction,
    text,
    timestamp,
    onCopy: async (value, btn) => {
      try {
        await navigator.clipboard.writeText(value);
        btn.textContent = 'Copied!';
        window.setTimeout(() => {
          btn.textContent = 'Copy';
        }, 1200);
      } catch {
        showBanner('Clipboard permission blocked. Select and copy the text manually.', true);
      }
    },
  });

  snippetsWrap.hidden = false;
  snippetsList.prepend(card);
}

// Create isolated signaling + transfer engine
let transfer = null;

const signaling = new SignalingClient({
  onReady(code) {
    activeRoomCode = code;
    pairingUrl = buildPairingUrl(code, window.location);
    pairingCodeEl.textContent = code;
    renderQrCode(qrImage, qrFallback, pairingUrl);
    setStatus('connecting', 'Waiting for Peer');
    showView(VIEW_STATE.SENDER_WAIT);
  },
  onIdTaken() {
    if (idRetryCount >= 3) {
      showErrorState('Could not reserve a unique room code. Please try again.');
      return;
    }
    idRetryCount += 1;
    startHostSession(generatePairingCode());
  },
  onConnected() {
    hideBanner();
    activeRoomCodeEl.textContent = activeRoomCode;
    setStatus('connected', 'Connected');
    resetFilePanel();
    switchSubtab('file');
    showView(VIEW_STATE.CONNECTED);
  },
  onData(data) {
    transfer?.handleRawData(data);
  },
  onClose() {
    transfer?.reset();
    revokeDownloadUrl();
    showErrorState('The other peer disconnected or closed their tab.');
  },
  onError(message) {
    transfer?.reset();
    revokeDownloadUrl();
    showErrorState(message);
  },
});

transfer = new TransferEngine(signaling, {
  onStatus(msg) {
    showBanner(msg);
  },
  onOfferSent(meta) {
    hideBanner();
    dropZone.hidden = true;
    sizeWarningBox.hidden = true;
    transferProgressBox.hidden = false;
    transferLabel.textContent = `Waiting for receiver to accept "${meta.name}"…`;
    transferPercent.textContent = '0%';
    transferBytes.textContent = `0 B / ${formatBytes(meta.size)}`;
  },
  onIncomingOffer(meta) {
    switchSubtab('file');
    resetFilePanel();
    dropZone.hidden = true;
    incomingFileName.textContent = meta.name;
    incomingFileMeta.textContent = `${formatBytes(meta.size)} · ${meta.mime}`;
    incomingConsentBox.hidden = false;
    showBanner(`Incoming file offer: "${meta.name}" (${formatBytes(meta.size)}).`);
  },
  onProgress({ direction, name, bytes, total }) {
    showProgress(direction, name, bytes, total);
  },
  onSendComplete(meta) {
    showResult({
      verified: true,
      fileName: meta.name,
      message: 'File sent successfully with SHA-256 checksum attached.',
      hashText: meta.sha256,
      allowSave: false,
    });
    showBanner(`Sent "${meta.name}" (${formatBytes(meta.size)}).`);
  },
  onReceiveComplete({ meta, blob, verified, reason, actualHash }) {
    revokeDownloadUrl();
    if (verified && blob) {
      readyDownloadUrl = URL.createObjectURL(blob);
      readyDownloadName = sanitizeFileName(meta.name);
      showResult({
        verified: true,
        fileName: meta.name,
        message: reason,
        hashText: actualHash,
        allowSave: true,
      });
      showBanner(`Received and verified "${meta.name}" (SHA-256 matched).`);
    } else {
      showResult({
        verified: false,
        fileName: meta.name,
        message: reason,
        hashText: actualHash || 'Verification failed',
        allowSave: false,
      });
      showBanner(`Integrity check failed for "${meta.name}". File was not saved.`, true);
    }
  },
  onDeclined(msg) {
    resetFilePanel();
    showBanner(msg);
  },
  onCancelled(msg) {
    resetFilePanel();
    showBanner(msg);
  },
  onText(text) {
    appendSnippet('Received', text);
    if (panelText.hidden) {
      showBanner('New text / link snippet received. Open the "Text / Link" tab to view.');
    }
  },
  onError(msg) {
    resetFilePanel();
    showBanner(msg, true);
  },
});

function showErrorState(message) {
  errorMessageEl.textContent = message;
  setStatus('error', 'Disconnected');
  showView(VIEW_STATE.ERROR);
}

function returnToIdle() {
  signaling.destroy();
  transfer.reset();
  revokeDownloadUrl();
  resetFilePanel();
  snippetsList.replaceChildren();
  snippetsWrap.hidden = true;
  activeRoomCode = '';
  pairingUrl = '';
  idRetryCount = 0;
  setStatus('idle', 'Ready');
  hideBanner();
  showView(VIEW_STATE.IDLE);
}

function startHostSession(code = generatePairingCode()) {
  if (!isWebCryptoAvailable()) {
    showBanner(
      'Web Crypto API requires https:// or http://localhost (cannot hash files over file://).',
      true,
    );
  }
  activeRoomCode = code;
  setStatus('connecting', 'Starting…');
  try {
    signaling.host(code);
  } catch (err) {
    showErrorState(err?.message || 'Could not start a hosting session.');
  }
}

function startJoinSession(rawCode) {
  const code = normalizeRoomCode(rawCode);
  if (code.length < 4) {
    showBanner('Please enter a valid 6-character pairing code.', true);
    return;
  }
  activeRoomCode = code;
  setStatus('connecting', 'Connecting…');
  try {
    signaling.join(code);
  } catch (err) {
    showErrorState(err?.message || 'Could not join the room.');
  }
}

function handleSelectedFile(file) {
  if (!file) return;
  hideBanner();

  if (file.size > HARD_LIMIT_BYTES) {
    showBanner(
      `"${sanitizeFileName(file.name)}" is ${formatBytes(file.size)} — over the 100 MB limit.`,
      true,
    );
    inputFile.value = '';
    return;
  }

  if (file.size >= SOFT_WARNING_BYTES) {
    pendingWarningFile = file;
    sizeWarningText.textContent = `Large file warning: "${sanitizeFileName(file.name)}" (${formatBytes(file.size)})`;
    sizeWarningBox.hidden = false;
    return;
  }

  transfer.offerFile(file);
}

// Event bindings
btnModeSend.addEventListener('click', () => {
  idRetryCount = 0;
  startHostSession();
});

btnModeReceive.addEventListener('click', () => {
  hideBanner();
  inputRoomCode.value = '';
  showView(VIEW_STATE.RECEIVER_JOIN);
  inputRoomCode.focus();
});

btnSenderCancel.addEventListener('click', returnToIdle);
btnReceiverCancel.addEventListener('click', returnToIdle);
btnDisconnect.addEventListener('click', returnToIdle);
btnErrorRetry.addEventListener('click', returnToIdle);
bannerClose.addEventListener('click', hideBanner);

btnCopyCode.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(activeRoomCode);
    showBanner(`Copied pairing code "${activeRoomCode}".`);
  } catch {
    showBanner('Could not copy automatically — select the code manually.', true);
  }
});

btnCopyLink.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(pairingUrl);
    showBanner('Copied shareable pairing link.');
  } catch {
    showBanner('Could not copy automatically — copy the URL from the browser bar.', true);
  }
});

joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  startJoinSession(inputRoomCode.value);
});

tabFile.addEventListener('click', () => switchSubtab('file'));
tabText.addEventListener('click', () => switchSubtab('text'));

// Drag & Drop / File Picker
dropZone.addEventListener('click', () => inputFile.click());
dropZone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    inputFile.click();
  }
});
dropZone.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropZone.classList.add('is-dragover');
});
dropZone.addEventListener('dragleave', () => {
  dropZone.classList.remove('is-dragover');
});
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('is-dragover');
  const file = e.dataTransfer?.files?.[0];
  handleSelectedFile(file);
});

inputFile.addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  handleSelectedFile(file);
});

btnWarnProceed.addEventListener('click', () => {
  const file = pendingWarningFile;
  pendingWarningFile = null;
  sizeWarningBox.hidden = true;
  if (file) transfer.offerFile(file);
});

btnWarnCancel.addEventListener('click', () => {
  pendingWarningFile = null;
  sizeWarningBox.hidden = true;
  inputFile.value = '';
});

btnAcceptFile.addEventListener('click', () => {
  hideBanner();
  transfer.acceptIncoming();
});

btnDeclineFile.addEventListener('click', () => {
  transfer.declineIncoming();
  resetFilePanel();
  showBanner('File offer declined.');
});

btnCancelTransfer.addEventListener('click', () => {
  transfer.cancel();
});

btnSaveFile.addEventListener('click', () => {
  if (!readyDownloadUrl) return;
  const a = document.createElement('a');
  a.href = readyDownloadUrl;
  a.download = readyDownloadName || 'download.bin';
  document.body.appendChild(a);
  a.click();
  a.remove();
});

btnResetTransfer.addEventListener('click', () => {
  hideBanner();
  resetFilePanel();
});

textForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const value = inputSnippet.value.trim();
  if (!value) return;
  const ok = transfer.sendText(value);
  if (ok) {
    appendSnippet('Sent', value);
    inputSnippet.value = '';
  } else {
    showBanner('Could not send text — peer may be disconnected.', true);
  }
});

// Auto-fill & join when opened via ?room=CODE link
const urlParams = new URLSearchParams(window.location.search);
const initialRoom = normalizeRoomCode(urlParams.get('room'));
if (initialRoom.length >= 4) {
  inputRoomCode.value = initialRoom;
  showView(VIEW_STATE.RECEIVER_JOIN);
  startJoinSession(initialRoom);
}
