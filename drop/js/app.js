import {
  HARD_LIMIT_BYTES,
  RAM_WARNING_BYTES,
  RESUME_RETRY_DELAYS_MS,
  SOFT_WARNING_BYTES,
  VIEW_STATE,
  clearRoomSession,
  loadRoomSession,
  saveRoomSession,
} from './state.js';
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
import { QrScanner, decodeQrFromImageFile } from './scanner.js';
import {
  createSnippetCard,
  renderQrCode,
  renderReceivedList,
  renderSendQueue,
} from './ui.js';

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
const btnScanQr = document.getElementById('btn-scan-qr');
const btnStopQr = document.getElementById('btn-stop-qr');
const inputQrPhoto = document.getElementById('input-qr-photo');
const qrInlineError = document.getElementById('qr-inline-error');
const qrScannerBox = document.getElementById('qr-scanner-box');
const qrVideo = document.getElementById('qr-video');
const qrCanvas = document.getElementById('qr-canvas');

// Connected controls
const activeRoomCodeEl = document.getElementById('active-room-code');
const directionPill = document.getElementById('direction-pill');
const btnDisconnect = document.getElementById('btn-disconnect');
const resumeBox = document.getElementById('resume-box');
const resumeText = document.getElementById('resume-text');
const resumeSub = document.getElementById('resume-sub');
const btnRetryResume = document.getElementById('btn-retry-resume');
const btnResumeLeave = document.getElementById('btn-resume-leave');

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
const btnAcceptBatch = document.getElementById('btn-accept-batch');
const btnDeclineFile = document.getElementById('btn-decline-file');

const transferProgressBox = document.getElementById('transfer-progress-box');
const transferLabel = document.getElementById('transfer-label');
const transferPercent = document.getElementById('transfer-percent');
const progressBarWrap = document.getElementById('progress-bar-wrap');
const progressFill = document.getElementById('progress-fill');
const transferBytes = document.getElementById('transfer-bytes');
const btnCancelTransfer = document.getElementById('btn-cancel-transfer');

// Queue & Received lists
const sendQueueWrap = document.getElementById('send-queue-wrap');
const sendQueueCount = document.getElementById('send-queue-count');
const sendQueueList = document.getElementById('send-queue-list');
const btnClearFinishedQueue = document.getElementById('btn-clear-finished-queue');

const ramWarningBox = document.getElementById('ram-warning-box');
const ramWarningText = document.getElementById('ram-warning-text');

const receivedCount = document.getElementById('received-count');
const receivedEmpty = document.getElementById('received-empty');
const receivedList = document.getElementById('received-list');
const btnClearReceived = document.getElementById('btn-clear-received');

// Text snippet controls
const textForm = document.getElementById('text-form');
const inputSnippet = document.getElementById('input-snippet');
const snippetsWrap = document.getElementById('snippets-wrap');
const snippetsList = document.getElementById('snippets-list');

// Error recovery
const errorMessageEl = document.getElementById('error-message');
const btnErrorReconnect = document.getElementById('btn-error-reconnect');
const btnErrorRetry = document.getElementById('btn-error-retry');
const btnInstallApp = document.getElementById('btn-install-app');
const iosInstallHint = document.getElementById('ios-install-hint');

// Runtime state
let activeRoomCode = '';
let lastRoomCode = '';
let lastIsHost = false;
let wakeLockSentinel = null;
let pairingUrl = '';
let resumeAttempt = 0;
let resumeTimer = null;
let resumeActive = false;
let isExplicitLeave = false;
let speedSamples = [];
let lastProgressDir = '';
let pendingWarningFiles = [];
let idRetryCount = 0;
let receivedCounter = 0;
let receivedEntries = []; // Append-only session list (newest at index 0)
let latestQueueSnapshot = [];
const qrScanner = new QrScanner();

function setQrError(message) {
  if (message) {
    qrInlineError.textContent = message;
    qrInlineError.hidden = false;
  } else {
    qrInlineError.textContent = '';
    qrInlineError.hidden = true;
  }
}

function stopQrScanner() {
  qrScanner.stop();
  qrScannerBox.hidden = true;
  btnScanQr.hidden = false;
}

function showView(viewKey) {
  for (const [key, section] of Object.entries(views)) {
    section.hidden = key !== viewKey;
  }
}

function setStatus(kind, label) {
  statusBadge.className = `status-badge status-${kind}`;
  statusText.textContent = label;
}

function setDirectionIndicator(direction) {
  if (direction === 'sending') {
    directionPill.textContent = 'Sending…';
    directionPill.hidden = false;
  } else if (direction === 'receiving') {
    directionPill.textContent = 'Receiving…';
    directionPill.hidden = false;
  } else {
    directionPill.textContent = '';
    directionPill.hidden = true;
  }
}

function showBanner(msg, variant = 'info') {
  bannerText.textContent = msg;
  const isError = variant === true || variant === 'error';
  const isWarn = variant === 'warn';
  banner.classList.toggle('banner-error', isError);
  banner.classList.toggle('banner-warn', isWarn);
  banner.hidden = false;
}

function hideBanner() {
  banner.hidden = true;
}

async function acquireWakeLock() {
  if (!navigator.wakeLock || typeof navigator.wakeLock.request !== 'function') return;
  if (document.visibilityState !== 'visible') return;
  if (wakeLockSentinel && !wakeLockSentinel.released) return;
  try {
    wakeLockSentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel.addEventListener('release', () => {
      wakeLockSentinel = null;
    });
  } catch {
    // Gracefully ignored if battery saver / browser policy blocks wake lock.
    wakeLockSentinel = null;
  }
}

async function releaseWakeLock() {
  if (!wakeLockSentinel) return;
  try {
    await wakeLockSentinel.release();
  } catch {
    // Ignore release errors.
  }
  wakeLockSentinel = null;
}

function revokeAllReceivedUrls() {
  for (const entry of receivedEntries) {
    if (entry.downloadUrl) {
      URL.revokeObjectURL(entry.downloadUrl);
      entry.downloadUrl = null;
    }
  }
}

function updateRamWarning() {
  const totalUnsavedBytes = receivedEntries.reduce(
    (sum, entry) => (entry.verified && entry.downloadUrl ? sum + entry.size : sum),
    0,
  );
  if (totalUnsavedBytes >= RAM_WARNING_BYTES) {
    ramWarningText.textContent = `Memory warning: ${formatBytes(totalUnsavedBytes)} of unsaved files held in browser RAM.`;
    ramWarningBox.hidden = false;
  } else {
    ramWarningBox.hidden = true;
  }
}

function refreshReceivedUi() {
  const count = receivedEntries.length;
  receivedCount.textContent = String(count);
  receivedEmpty.hidden = count > 0;
  btnClearReceived.hidden = count === 0;

  renderReceivedList(receivedList, receivedEntries, {
    onSave(id) {
      const entry = receivedEntries.find((item) => item.id === id);
      if (!entry || !entry.verified || !entry.downloadUrl) return;
      const a = document.createElement('a');
      a.href = entry.downloadUrl;
      a.download = entry.name || 'download.bin';
      document.body.appendChild(a);
      a.click();
      a.remove();
    },
    onDismiss(id) {
      const idx = receivedEntries.findIndex((item) => item.id === id);
      if (idx === -1) return;
      const [removed] = receivedEntries.splice(idx, 1);
      if (removed?.downloadUrl) {
        URL.revokeObjectURL(removed.downloadUrl);
        removed.downloadUrl = null;
      }
      refreshReceivedUi();
    },
    onTogglePreview(id) {
      for (const entry of receivedEntries) {
        if (entry.id === id) {
          entry.expanded = !entry.expanded;
        }
      }
      refreshReceivedUi();
    },
  });
  updateRamWarning();
}

function refreshQueueUi(snapshot) {
  latestQueueSnapshot = snapshot;
  sendQueueCount.textContent = String(snapshot.length);
  sendQueueWrap.hidden = snapshot.length === 0;
  renderSendQueue(sendQueueList, snapshot, (id) => {
    transfer?.removeQueued(id);
  });
}

function hideActiveTransferWidgets() {
  incomingConsentBox.hidden = true;
  transferProgressBox.hidden = true;
  progressFill.style.width = '0%';
  progressBarWrap.setAttribute('aria-valuenow', '0');
  transferPercent.textContent = '0%';
  setDirectionIndicator('idle');
}

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return `~${Math.ceil(seconds)}s left`;
  const mins = Math.floor(seconds / 60);
  const secs = Math.ceil(seconds % 60);
  return `~${mins}m ${secs}s left`;
}

function showProgress(direction, name, bytes, total) {
  incomingConsentBox.hidden = true;
  transferProgressBox.hidden = false;

  const now = Date.now();
  if (direction !== lastProgressDir || bytes === 0) {
    speedSamples = [];
    lastProgressDir = direction;
  }
  speedSamples.push({ t: now, b: bytes });
  // Keep 2.5-second rolling window for smooth MB/s & ETA
  const cutoff = now - 2500;
  while (speedSamples.length > 2 && speedSamples[0].t < cutoff) {
    speedSamples.shift();
  }

  let speedText = '';
  let etaText = '';
  if (speedSamples.length >= 2) {
    const first = speedSamples[0];
    const last = speedSamples[speedSamples.length - 1];
    const dt = (last.t - first.t) / 1000;
    const db = last.b - first.b;
    if (dt >= 0.15 && db > 0) {
      const bytesPerSec = db / dt;
      speedText = `${formatBytes(bytesPerSec)}/s`;
      const remaining = Math.max(0, total - bytes);
      if (remaining > 0) etaText = formatEta(remaining / bytesPerSec);
    }
  }

  const pct = total > 0 ? Math.min(100, Math.round((bytes / total) * 100)) : 100;
  transferLabel.textContent = `${direction === 'send' ? 'Sending' : 'Receiving'} ${name}`;
  transferPercent.textContent = `${pct}%`;
  progressFill.style.width = `${pct}%`;
  progressBarWrap.setAttribute('aria-valuenow', String(pct));
  const metaParts = [`${formatBytes(bytes)} / ${formatBytes(total)}`];
  if (speedText) metaParts.push(speedText);
  if (etaText) metaParts.push(etaText);
  transferBytes.textContent = metaParts.join(' · ');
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

// Create isolated signaling + bidirectional transfer engine
let transfer = null;

function cancelResumeTimer() {
  if (resumeTimer) {
    window.clearTimeout(resumeTimer);
    resumeTimer = null;
  }
}

function showResumeBox(title, sub, { showRetry = false } = {}) {
  resumeText.textContent = title;
  resumeSub.textContent = sub;
  btnRetryResume.hidden = !showRetry;
  resumeBox.hidden = false;
}

function hideResumeBox() {
  resumeBox.hidden = true;
  btnRetryResume.hidden = true;
}

function scheduleAutoResume() {
  if (isExplicitLeave || !lastRoomCode || lastIsHost) return;
  if (signaling.isHealthy()) {
    resumeActive = false;
    resumeAttempt = 0;
    hideResumeBox();
    return;
  }

  if (resumeAttempt >= RESUME_RETRY_DELAYS_MS.length) {
    resumeActive = false;
    setStatus('error', 'Paused');
    showResumeBox(
      'Could not resume automatically.',
      'Check your internet connection and tap "Retry Resume", or leave the room.',
      { showRetry: true },
    );
    return;
  }

  const delay = RESUME_RETRY_DELAYS_MS[resumeAttempt];
  const attemptLabel = `${resumeAttempt + 1}/${RESUME_RETRY_DELAYS_MS.length}`;
  resumeAttempt += 1;
  resumeActive = true;

  setStatus('connecting', 'Resuming…');
  showResumeBox(
    `Resuming connection… (attempt ${attemptLabel})`,
    'Your received files and thumbnails stay safe right below.',
    { showRetry: false },
  );

  cancelResumeTimer();
  resumeTimer = window.setTimeout(() => {
    resumeTimer = null;
    if (isExplicitLeave || !lastRoomCode || signaling.isHealthy()) return;
    try {
      signaling.join(lastRoomCode, { isResume: true });
    } catch {
      scheduleAutoResume();
    }
  }, delay);
}

function triggerManualResume() {
  cancelResumeTimer();
  resumeAttempt = 0;
  resumeActive = false;
  if (lastIsHost && lastRoomCode) {
    startHostSession(lastRoomCode, { isResume: true });
  } else {
    scheduleAutoResume();
  }
}

const signaling = new SignalingClient({
  onReady(code) {
    activeRoomCode = code;
    lastRoomCode = code;
    lastIsHost = true;
    saveRoomSession(code, true);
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
    cancelResumeTimer();
    resumeAttempt = 0;
    resumeActive = false;
    isExplicitLeave = false;
    hideResumeBox();
    lastRoomCode = activeRoomCode;
    saveRoomSession(activeRoomCode, lastIsHost);
    activeRoomCodeEl.textContent = activeRoomCode;
    setStatus('connected', 'Connected');
    hideActiveTransferWidgets();
    sizeWarningBox.hidden = true;
    pendingWarningFiles = [];
    showView(VIEW_STATE.CONNECTED);
    acquireWakeLock();
  },
  onReconnecting() {
    setStatus('connecting', 'Resuming…');
    showResumeBox(
      'Connection paused / Reconnecting…',
      'Keep both tabs open. Your received files stay safe right below.',
      { showRetry: false },
    );
    showBanner('Connection paused / Reconnecting…', 'warn');
  },
  onReconnected() {
    cancelResumeTimer();
    resumeAttempt = 0;
    resumeActive = false;
    hideResumeBox();
    hideBanner();
    activeRoomCodeEl.textContent = activeRoomCode;
    setStatus('connected', 'Connected');
    showView(VIEW_STATE.CONNECTED);
    acquireWakeLock();
    // Flush any queued outgoing files cleanly after resume
    transfer?._processNextInQueue();
  },
  onPeerPaused(msg) {
    // Host keeps the room open for 3 minutes — never wipe Received Files!
    transfer?.handleTransientPause('Interrupted / Failed — peer paused');
    hideActiveTransferWidgets();
    setStatus('connecting', 'Peer paused');
    showResumeBox(
      msg || 'Peer paused — waiting to resume…',
      'Room stays open for 3 minutes. Received files and thumbnails remain safe below.',
      { showRetry: false },
    );
  },
  onPauseExpired(msg) {
    releaseWakeLock();
    clearRoomSession();
    transfer?.handleDisconnect();
    hideActiveTransferWidgets();
    hideResumeBox();
    lastRoomCode = '';
    showErrorState(msg || 'Room pause window expired. Session closed.');
  },
  onConnectionDropped(msg) {
    transfer?.handleTransientPause('Interrupted / Failed — connection paused');
    hideActiveTransferWidgets();
    if (!lastIsHost && !isExplicitLeave && lastRoomCode) {
      showView(VIEW_STATE.CONNECTED);
      scheduleAutoResume();
    } else {
      showErrorState(msg || 'Connection paused.');
    }
  },
  onPeerLeft(msg) {
    // Explicit session-leave from the other peer -> end immediately with zero wait!
    releaseWakeLock();
    cancelResumeTimer();
    clearRoomSession();
    transfer?.handleDisconnect();
    hideActiveTransferWidgets();
    hideResumeBox();
    lastRoomCode = '';
    showErrorState(msg || 'The other peer left the room.');
  },
  onData(data) {
    transfer?.handleRawData(data);
  },
  onClose(reason) {
    releaseWakeLock();
    transfer?.handleDisconnect();
    hideActiveTransferWidgets();
    showErrorState(reason || 'The other peer disconnected or closed their tab.');
  },
  onError(message) {
    if (resumeActive && !isExplicitLeave && !lastIsHost && lastRoomCode) {
      transfer?.handleTransientPause('Interrupted / Failed — retrying connection');
      scheduleAutoResume();
      return;
    }
    releaseWakeLock();
    transfer?.handleDisconnect();
    hideActiveTransferWidgets();
    showErrorState(message);
  },
});

transfer = new TransferEngine(signaling, {
  onStatus(msg) {
    showBanner(msg);
  },
  onDirectionChange(direction) {
    setDirectionIndicator(direction);
  },
  onQueueUpdate(snapshot) {
    refreshQueueUi(snapshot);
  },
  onQueueIdle() {
    if (!transfer.isBusyReceiving()) {
      transferProgressBox.hidden = true;
    }
  },
  onOfferSent(meta) {
    hideBanner();
    transferProgressBox.hidden = false;
    transferLabel.textContent = `Waiting for peer to accept "${meta.name}"…`;
    transferPercent.textContent = '0%';
    progressFill.style.width = '0%';
    progressBarWrap.setAttribute('aria-valuenow', '0');
    transferBytes.textContent = `0 B / ${formatBytes(meta.size)}`;
  },
  onIncomingOffer(meta) {
    transferProgressBox.hidden = true;
    incomingFileName.textContent = meta.name;
    incomingFileMeta.textContent = `${formatBytes(meta.size)} · ${meta.mime}`;

    if (meta.batchId && meta.batchCount > 1) {
      btnAcceptBatch.textContent = `Accept all ${meta.batchCount} files (${formatBytes(meta.batchTotalBytes)})`;
      btnAcceptBatch.hidden = false;
    } else {
      btnAcceptBatch.hidden = true;
    }

    incomingConsentBox.hidden = false;
    showBanner(`Incoming file offer: "${meta.name}" (${formatBytes(meta.size)}).`);
  },
  onAutoAcceptOffer(meta) {
    showBanner(`Auto-accepted "${meta.name}" (${formatBytes(meta.size)}) from batch.`);
  },
  onProgress({ direction, name, bytes, total }) {
    showProgress(direction, name, bytes, total);
    if (direction === 'send' && latestQueueSnapshot.length > 0) {
      refreshQueueUi(latestQueueSnapshot);
    }
  },
  onVerifying(meta) {
    transferProgressBox.hidden = false;
    transferLabel.textContent = `Verifying SHA-256 for "${meta.name}"…`;
    transferPercent.textContent = '100%';
    progressFill.style.width = '100%';
    progressBarWrap.setAttribute('aria-valuenow', '100');
    transferBytes.textContent = `${formatBytes(meta.size)} · Checking integrity…`;
  },
  onSendComplete(meta) {
    transferProgressBox.hidden = true;
    showBanner(`Sent "${meta.name}" (${formatBytes(meta.size)}).`);
  },
  onReceiveComplete({ meta, blob, verified, previewMime, reason, actualHash }) {
    transferProgressBox.hidden = true;
    receivedCounter += 1;
    const downloadUrl = verified && blob ? URL.createObjectURL(blob) : null;

    receivedEntries.unshift({
      id: `rx-${Date.now()}-${receivedCounter}`,
      name: sanitizeFileName(meta.name),
      size: meta.size,
      verified,
      previewMime: verified ? previewMime || '' : '',
      expanded: false,
      reason,
      actualHash: actualHash || '',
      downloadUrl,
    });

    refreshReceivedUi();
    if (verified) {
      showBanner(`Received and verified "${meta.name}" (SHA-256 matched).`);
    } else {
      showBanner(`Integrity check failed for "${meta.name}". Corrupted file discarded.`, true);
    }
  },
  onDeclined(msg) {
    transferProgressBox.hidden = true;
    showBanner(msg);
  },
  onCancelled(msg) {
    hideActiveTransferWidgets();
    showBanner(msg);
  },
  onText(text) {
    appendSnippet('Received', text);
    showBanner('New text / link snippet received.');
  },
  onError(msg) {
    showBanner(msg, true);
  },
});

function showErrorState(message) {
  errorMessageEl.textContent = message;
  btnErrorReconnect.hidden = !lastRoomCode;
  setStatus('error', 'Disconnected');
  showView(VIEW_STATE.ERROR);
}

function returnToIdle({ sendByeSignal = false } = {}) {
  isExplicitLeave = true;
  cancelResumeTimer();
  resumeAttempt = 0;
  resumeActive = false;
  stopQrScanner();
  releaseWakeLock();
  if (sendByeSignal) {
    signaling.sendSessionLeave();
  }
  clearRoomSession();
  signaling.destroy();
  transfer.reset();
  revokeAllReceivedUrls();
  receivedEntries = [];
  refreshReceivedUi();
  hideActiveTransferWidgets();
  hideResumeBox();
  sizeWarningBox.hidden = true;
  pendingWarningFiles = [];
  snippetsList.replaceChildren();
  snippetsWrap.hidden = true;
  activeRoomCode = '';
  lastRoomCode = '';
  pairingUrl = '';
  idRetryCount = 0;
  setStatus('idle', 'Ready');
  hideBanner();
  showView(VIEW_STATE.IDLE);
}

function startHostSession(code = generatePairingCode(), { isResume = false } = {}) {
  if (!isWebCryptoAvailable()) {
    showBanner(
      'Web Crypto API requires https:// or http://localhost (cannot hash files over file://).',
      true,
    );
  }
  isExplicitLeave = false;
  activeRoomCode = code;
  lastRoomCode = code;
  lastIsHost = true;
  saveRoomSession(code, true);
  transfer.setRole(true);
  setStatus('connecting', isResume ? 'Resuming…' : 'Starting…');
  try {
    signaling.host(code, { isResume });
  } catch (err) {
    showErrorState(err?.message || 'Could not start a room.');
  }
}

function startJoinSession(rawCode, { isResume = false } = {}) {
  stopQrScanner();
  const code = normalizeRoomCode(rawCode);
  if (code.length < 4) {
    showBanner('Please enter a valid 6-character room code.', true);
    return;
  }
  isExplicitLeave = false;
  activeRoomCode = code;
  lastRoomCode = code;
  lastIsHost = false;
  saveRoomSession(code, false);
  transfer.setRole(false);
  setStatus('connecting', isResume ? 'Resuming…' : 'Connecting…');
  try {
    signaling.join(code, { isResume });
  } catch (err) {
    showErrorState(err?.message || 'Could not join the room.');
  }
}

function handleSelectedFiles(fileList) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (files.length === 0) return;

  const rejected = [];
  const warningFiles = [];
  const safeFiles = [];

  for (const file of files) {
    if (file.size > HARD_LIMIT_BYTES) {
      rejected.push(`${sanitizeFileName(file.name)} (${formatBytes(file.size)})`);
    } else if (file.size >= SOFT_WARNING_BYTES) {
      warningFiles.push(file);
    } else {
      safeFiles.push(file);
    }
  }

  if (safeFiles.length > 0) {
    transfer.enqueueFiles(safeFiles);
  }

  if (rejected.length > 0) {
    showBanner(`Skipped over-limit (>100 MB): ${rejected.join(', ')}.`, true);
  }

  if (warningFiles.length > 0) {
    pendingWarningFiles = pendingWarningFiles.concat(warningFiles);
    const totalWarnBytes = pendingWarningFiles.reduce((sum, f) => sum + f.size, 0);
    sizeWarningText.textContent = `Large file warning: ${pendingWarningFiles.length} file(s) ≥ 50 MB (${formatBytes(totalWarnBytes)} total).`;
    sizeWarningBox.hidden = false;
  }

  inputFile.value = '';
}

window.addEventListener('beforeunload', () => {
  stopQrScanner();
  releaseWakeLock();
  revokeAllReceivedUrls();
});

// Smart wake-up recovery on tab visible, iOS bfcache pageshow, or network regained
function handleWakeRecovery() {
  if (isExplicitLeave || !lastRoomCode) return;
  if (views[VIEW_STATE.CONNECTED].hidden) return;
  acquireWakeLock();
  // Never kill an in-flight PeerJS open or WebRTC handshake!
  if (signaling.isConnecting()) return;
  if (signaling.isHealthy()) {
    signaling.attemptRecovery();
  } else if (lastIsHost) {
    signaling.attemptRecovery();
  } else if (!resumeActive) {
    scheduleAutoResume();
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') {
    // Always stop camera tracks immediately when tab goes to background
    if (qrScanner.isActive()) {
      stopQrScanner();
    }
    return;
  }
  if (document.visibilityState === 'visible') {
    handleWakeRecovery();
  }
});
window.addEventListener('pageshow', (e) => {
  if (e.persisted) {
    handleWakeRecovery();
  }
});
window.addEventListener('online', handleWakeRecovery);

// Close any expanded inline image preview with Escape
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  let changed = false;
  for (const entry of receivedEntries) {
    if (entry.expanded) {
      entry.expanded = false;
      changed = true;
    }
  }
  if (changed) refreshReceivedUi();
});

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

btnSenderCancel.addEventListener('click', () => returnToIdle({ sendByeSignal: false }));
btnReceiverCancel.addEventListener('click', () => returnToIdle({ sendByeSignal: false }));
btnDisconnect.addEventListener('click', () => returnToIdle({ sendByeSignal: true }));
btnResumeLeave.addEventListener('click', () => returnToIdle({ sendByeSignal: true }));
btnRetryResume.addEventListener('click', triggerManualResume);
btnErrorReconnect.addEventListener('click', () => {
  if (!lastRoomCode) {
    returnToIdle({ sendByeSignal: false });
    return;
  }
  hideBanner();
  if (lastIsHost) {
    startHostSession(lastRoomCode, { isResume: true });
  } else {
    startJoinSession(lastRoomCode, { isResume: true });
  }
});
btnErrorRetry.addEventListener('click', () => returnToIdle({ sendByeSignal: false }));
bannerClose.addEventListener('click', hideBanner);

btnCopyCode.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(activeRoomCode);
    showBanner(`Copied room code "${activeRoomCode}".`);
  } catch {
    showBanner('Could not copy automatically — select the code manually.', true);
  }
});

btnCopyLink.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(pairingUrl);
    showBanner('Copied shareable room link.');
  } catch {
    showBanner('Could not copy automatically — copy the URL from the browser bar.', true);
  }
});

joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  startJoinSession(inputRoomCode.value);
});

btnScanQr.addEventListener('click', async () => {
  hideBanner();
  setQrError('');
  btnScanQr.hidden = true;
  qrScannerBox.hidden = false;

  const started = await qrScanner.start(qrVideo, qrCanvas, {
    onCode(roomCode) {
      stopQrScanner();
      setQrError('');
      inputRoomCode.value = roomCode;
      showBanner(`Scanned room "${roomCode}". Connecting…`);
      startJoinSession(roomCode);
    },
    onError(message) {
      stopQrScanner();
      setQrError(message);
      showBanner(message, true);
    },
  });

  if (!started) {
    stopQrScanner();
  }
});

inputQrPhoto.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  inputQrPhoto.value = '';
  if (!file) return;
  hideBanner();
  setQrError('');
  try {
    const roomCode = await decodeQrFromImageFile(file);
    if (!roomCode) {
      const msg = 'No valid NKM Drop QR code found in that photo. Try a clearer shot or type the code.';
      setQrError(msg);
      showBanner(msg, true);
      return;
    }
    inputRoomCode.value = roomCode;
    showBanner(`Scanned room "${roomCode}". Connecting…`);
    startJoinSession(roomCode);
  } catch {
    const msg = 'Could not read that photo. Please try again or enter the 6-character code.';
    setQrError(msg);
    showBanner(msg, true);
  }
});

btnStopQr.addEventListener('click', () => {
  stopQrScanner();
  setQrError('');
});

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
  handleSelectedFiles(e.dataTransfer?.files);
});

inputFile.addEventListener('change', (e) => {
  handleSelectedFiles(e.target.files);
});

btnWarnProceed.addEventListener('click', () => {
  const files = pendingWarningFiles;
  pendingWarningFiles = [];
  sizeWarningBox.hidden = true;
  if (files.length > 0) transfer.enqueueFiles(files);
});

btnWarnCancel.addEventListener('click', () => {
  pendingWarningFiles = [];
  sizeWarningBox.hidden = true;
  inputFile.value = '';
});

btnAcceptFile.addEventListener('click', () => {
  hideBanner();
  transfer.acceptIncoming();
});

btnAcceptBatch.addEventListener('click', () => {
  hideBanner();
  transfer.acceptAllInBatch();
});

btnDeclineFile.addEventListener('click', () => {
  transfer.declineIncoming();
  incomingConsentBox.hidden = true;
  showBanner('File offer declined.');
});

btnCancelTransfer.addEventListener('click', () => {
  transfer.cancelCurrent();
});

btnClearFinishedQueue.addEventListener('click', () => {
  transfer.clearFinishedQueue();
});

btnClearReceived.addEventListener('click', () => {
  if (receivedEntries.length === 0) return;
  if (
    !window.confirm(
      'Clear all received files from this session list? Make sure you saved any files you need.',
    )
  ) {
    return;
  }
  revokeAllReceivedUrls();
  receivedEntries = [];
  refreshReceivedUi();
  showBanner('Cleared all received files and freed browser memory.');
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

// Auto-fill & join when opened via ?room=CODE link, auto-open camera on ?action=scan,
// OR auto-resume from sessionStorage
const urlParams = new URLSearchParams(window.location.search);
const initialRoom = normalizeRoomCode(urlParams.get('room'));
const initialAction = urlParams.get('action');
if (initialRoom.length >= 4) {
  // Always clear stale sessionStorage so an old room never hijacks a fresh QR scan
  clearRoomSession();
  inputRoomCode.value = initialRoom;
  showView(VIEW_STATE.RECEIVER_JOIN);
  startJoinSession(initialRoom);
} else if (initialAction === 'scan') {
  clearRoomSession();
  showView(VIEW_STATE.RECEIVER_JOIN);
  window.setTimeout(() => {
    btnScanQr.click();
  }, 100);
} else {
  const savedSession = loadRoomSession();
  if (savedSession) {
    lastRoomCode = savedSession.roomCode;
    lastIsHost = savedSession.isHost;
    activeRoomCode = savedSession.roomCode;
    activeRoomCodeEl.textContent = savedSession.roomCode;
    if (savedSession.isHost) {
      showView(VIEW_STATE.CONNECTED);
      startHostSession(savedSession.roomCode, { isResume: true });
    } else {
      showView(VIEW_STATE.CONNECTED);
      scheduleAutoResume();
    }
  }
}

// PWA Install Prompt (Android Chrome) & subtle iOS Safari Add-to-Home-Screen hint
let deferredInstallPrompt = null;
const isStandalone =
  window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
const isIosSafari =
  /iPad|iPhone|iPod/.test(navigator.userAgent || '') &&
  /Safari/.test(navigator.userAgent || '') &&
  !/CriOS|FxiOS|EdgiOS/.test(navigator.userAgent || '');

if (isIosSafari && !isStandalone && iosInstallHint) {
  iosInstallHint.hidden = false;
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  if (isStandalone) return;
  deferredInstallPrompt = e;
  if (btnInstallApp) btnInstallApp.hidden = false;
});

btnInstallApp?.addEventListener('click', async () => {
  if (!deferredInstallPrompt) return;
  deferredInstallPrompt.prompt();
  try {
    await deferredInstallPrompt.userChoice;
  } catch {
    // Ignore dismissed choice errors.
  }
  deferredInstallPrompt = null;
  btnInstallApp.hidden = true;
});

window.addEventListener('appinstalled', () => {
  deferredInstallPrompt = null;
  if (btnInstallApp) btnInstallApp.hidden = true;
  if (iosInstallHint) iosInstallHint.hidden = true;
});

// Safe Service Worker registration (static app shell only; never caches PeerJS/WebRTC)
if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
      // Non-fatal if browser blocks SW registration.
    });
  });
}
