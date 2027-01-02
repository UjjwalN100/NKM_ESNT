import {
  BUFFERED_HIGH_WATER_MARK,
  BUFFERED_LOW_WATER_MARK,
  CHUNK_SIZE,
  HARD_LIMIT_BYTES,
  MAX_CHUNK_SIZE,
  MIN_CHUNK_SIZE,
  PROGRESS_THROTTLE_MS,
  QUEUE_STATUS,
  READ_WINDOW_BYTES,
} from './state.js';
import {
  computeSha256Hex,
  getSafePreviewMime,
  sanitizeFileName,
  sanitizeMimeType,
  validateControlMessage,
} from './security.js';

function isBinaryChunk(data) {
  return data instanceof ArrayBuffer || ArrayBuffer.isView(data);
}

/**
 * Computes a safe WebRTC DataChannel chunk size from sctp.maxMessageSize,
 * reserving 25% overhead headroom for SCTP/PeerJS framing.
 * Never exceeds maxMessageSize, falls back to 64 KB if unavailable.
 */
export function computeSafeChunkSize(maxMessageSize) {
  const max = Number(maxMessageSize);
  if (!Number.isFinite(max) || max <= 0) return CHUNK_SIZE;
  const withHeadroom = Math.min(Math.floor(max * 0.75), Math.max(1024, Math.floor(max - 1024)));
  if (withHeadroom < MIN_CHUNK_SIZE) {
    return Math.max(4096, Math.min(withHeadroom, Math.floor(max)));
  }
  return Math.min(MAX_CHUNK_SIZE, withHeadroom);
}

function yieldOneFrame() {
  return new Promise((resolve) => {
    if (typeof globalThis.requestAnimationFrame === 'function') {
      globalThis.requestAnimationFrame(() => resolve());
    } else {
      globalThis.setTimeout(resolve, 0);
    }
  });
}

/**
 * Waits until bufferedAmount drops below the low watermark, OR resolves immediately
 * if the transfer is cancelled or disconnected (via registerAbort callback).
 */
export function waitForBufferDrain(dataChannel, isCancelled, registerAbort) {
  return new Promise((resolve) => {
    if (!dataChannel || isCancelled() || dataChannel.bufferedAmount <= BUFFERED_HIGH_WATER_MARK) {
      resolve();
      return;
    }

    let settled = false;
    let pollTimer = null;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (pollTimer !== null) {
        globalThis.clearTimeout(pollTimer);
        pollTimer = null;
      }
      try {
        dataChannel.removeEventListener?.('bufferedamountlow', finish);
      } catch {
        // Ignore cleanup errors.
      }
      registerAbort?.(null);
      resolve();
    };

    registerAbort?.(finish);

    try {
      dataChannel.bufferedAmountLowThreshold = BUFFERED_LOW_WATER_MARK;
      dataChannel.addEventListener?.('bufferedamountlow', finish, { once: true });
    } catch {
      // Fallback polling below handles mobile WebViews without bufferedamountlow.
    }

    const poll = () => {
      if (settled || isCancelled() || dataChannel.bufferedAmount <= BUFFERED_HIGH_WATER_MARK) {
        finish();
        return;
      }
      pollTimer = globalThis.setTimeout(poll, 20);
    };
    pollTimer = globalThis.setTimeout(poll, 20);
  });
}

let idCounter = 0;
function nextTransferId() {
  idCounter += 1;
  return `t-${Date.now()}-${idCounter}`;
}

let batchCounter = 0;
function nextBatchId() {
  batchCounter += 1;
  return `b-${Date.now()}-${batchCounter}`;
}

/**
 * Safe serialized full-duplex P2P transfer engine.
 * - Both peers can send and receive files in the same live session.
 * - Only one active file transfer runs at a time (chunks never collide).
 * - Every file control message carries a unique transferId; stale messages are ignored.
 * - Simultaneous file-offer tie-breaker: Room Host goes first; Joiner yields & auto-retries.
 * - Text/link snippets remain instant and unblocked at all times.
 */
export class TransferEngine {
  constructor(signaling, handlers = {}) {
    this.signaling = signaling;
    this.handlers = handlers;

    this.isHost = false;

    // Sender sequential queue state
    this.queue = [];
    this.activeSendItem = null;
    this.sendingActive = false;
    this.cancelledCurrent = false;
    this.retryTimer = null;
    this._abortDrainWait = null;

    // Receiver state
    this.incomingMeta = null;
    this.incomingChunks = [];
    this.incomingBytes = 0;
    this.acceptingIncoming = false;

    // Optional receiver batch auto-accept state (resets after batch finishes)
    this.acceptedBatchId = '';
    this.acceptedBatchRemaining = 0;
  }

  setRole(isHost) {
    this.isHost = Boolean(isHost);
  }

  _unblockDrainWait() {
    if (this._abortDrainWait) {
      const wake = this._abortDrainWait;
      this._abortDrainWait = null;
      wake();
    }
  }

  _clearRetryTimer() {
    if (this.retryTimer) {
      globalThis.clearTimeout?.(this.retryTimer);
      this.retryTimer = null;
    }
  }

  _sendJson(obj) {
    return this.signaling.send(JSON.stringify(obj));
  }

  _emitQueue() {
    const snapshot = this.queue.map((item) => ({
      id: item.transferId,
      name: item.name,
      size: item.size,
      status: item.status,
      progressBytes: item.progressBytes,
      sha256: item.sha256,
      error: item.error,
    }));
    this.handlers.onQueueUpdate?.(snapshot);
  }

  _emitDirection() {
    if (this.activeSendItem) {
      this.handlers.onDirectionChange?.('sending');
    } else if (this.incomingMeta) {
      this.handlers.onDirectionChange?.('receiving');
    } else {
      this.handlers.onDirectionChange?.('idle');
    }
  }

  isBusyReceiving() {
    return Boolean(this.incomingMeta);
  }

  /**
   * Appends one or more validated files to the sender queue without overwriting
   * active or pending items, and starts sequential processing if idle.
   */
  enqueueFiles(files) {
    const valid = Array.from(files || []).filter(Boolean);
    if (valid.length === 0) return;

    const batchId = valid.length > 1 ? nextBatchId() : '';
    const batchCount = valid.length;
    const batchTotalBytes = valid.reduce((sum, f) => sum + (Number(f.size) || 0), 0);

    for (const file of valid) {
      this.queue.push({
        transferId: nextTransferId(),
        file,
        name: sanitizeFileName(file.name),
        size: file.size,
        mime: sanitizeMimeType(file.type),
        status: QUEUE_STATUS.QUEUED,
        progressBytes: 0,
        sha256: '',
        error: '',
        batchId,
        batchCount,
        batchTotalBytes,
      });
    }

    this._emitQueue();
    this._processNextInQueue();
  }

  removeQueued(transferId) {
    const idx = this.queue.findIndex(
      (item) => item.transferId === transferId && item.status === QUEUE_STATUS.QUEUED,
    );
    if (idx === -1) return false;
    this.queue.splice(idx, 1);
    this._emitQueue();
    return true;
  }

  clearFinishedQueue() {
    this.queue = this.queue.filter(
      (item) =>
        item.status === QUEUE_STATUS.QUEUED ||
        item.status === QUEUE_STATUS.HASHING ||
        item.status === QUEUE_STATUS.AWAITING_CONSENT ||
        item.status === QUEUE_STATUS.SENDING,
    );
    this._emitQueue();
  }

  async _processNextInQueue() {
    // Wait politely if we already have an active send OR an active incoming receive.
    if (this.activeSendItem || this.incomingMeta) return;

    const next = this.queue.find((item) => item.status === QUEUE_STATUS.QUEUED);
    if (!next) {
      this._emitDirection();
      this.handlers.onQueueIdle?.();
      return;
    }

    this._clearRetryTimer();
    this.activeSendItem = next;
    this.cancelledCurrent = false;
    this._emitDirection();

    if (next.size > HARD_LIMIT_BYTES) {
      this._finishActiveSend(QUEUE_STATUS.FAILED, 'File exceeds 100 MB limit.');
      return;
    }

    // Reuse precomputed SHA-256 if this item was previously yielded by tie-breaker
    if (!next.sha256) {
      next.status = QUEUE_STATUS.HASHING;
      next.error = '';
      this._emitQueue();
      this.handlers.onStatus?.(`Hashing "${next.name}" (SHA-256)…`);
      await yieldOneFrame();

      try {
        const fullBuffer = await next.file.arrayBuffer();
        next.sha256 = await computeSha256Hex(fullBuffer);
      } catch (err) {
        this._finishActiveSend(
          QUEUE_STATUS.FAILED,
          err?.message || 'Could not compute SHA-256 hash.',
        );
        return;
      }

      if (this.cancelledCurrent || this.activeSendItem !== next) {
        return;
      }

      // If an incoming offer arrived while we were hashing, yield to host tie-breaker
      if (this.incomingMeta) {
        next.status = QUEUE_STATUS.QUEUED;
        next.error = 'Waiting for incoming transfer…';
        this.activeSendItem = null;
        this._emitQueue();
        this._emitDirection();
        return;
      }
    }

    const meta = {
      type: 'file-offer',
      transferId: next.transferId,
      name: next.name,
      size: next.size,
      mime: next.mime,
      sha256: next.sha256,
      batchId: next.batchId,
      batchCount: next.batchCount,
      batchTotalBytes: next.batchTotalBytes,
    };

    const sent = this._sendJson(meta);
    if (!sent) {
      this.handleDisconnect();
      return;
    }

    next.status = QUEUE_STATUS.AWAITING_CONSENT;
    next.error = '';
    this._emitQueue();
    this.handlers.onOfferSent?.(meta);
  }

  _finishActiveSend(status, error = '') {
    if (!this.activeSendItem) return;
    const finished = this.activeSendItem;
    finished.status = status;
    finished.error = error;
    finished.file = null; // Free file reference promptly
    this.activeSendItem = null;
    this.sendingActive = false;
    this.cancelledCurrent = false;
    this._emitQueue();
    this._emitDirection();
    this._processNextInQueue();
  }

  _yieldActiveOfferBackToQueue(note = 'Yielded to host — queued') {
    if (!this.activeSendItem) return;
    const yielded = this.activeSendItem;
    yielded.status = QUEUE_STATUS.QUEUED;
    yielded.error = note;
    this.activeSendItem = null;
    this.sendingActive = false;
    this.cancelledCurrent = false;
    this._emitQueue();
  }

  acceptIncoming() {
    if (!this.incomingMeta) return;
    this.acceptingIncoming = true;
    this.incomingChunks = [];
    this.incomingBytes = 0;
    this._sendJson({ type: 'file-accept', transferId: this.incomingMeta.transferId });
    this._emitDirection();
    this.handlers.onProgress?.({
      direction: 'receive',
      name: this.incomingMeta.name,
      bytes: 0,
      total: this.incomingMeta.size,
    });
  }

  acceptAllInBatch() {
    const meta = this.incomingMeta;
    if (!meta || !meta.batchId || meta.batchCount <= 1) {
      this.acceptIncoming();
      return;
    }
    this.acceptedBatchId = meta.batchId;
    this.acceptedBatchRemaining = meta.batchCount;
    this.acceptIncoming();
  }

  _clearBatchAutoAccept() {
    this.acceptedBatchId = '';
    this.acceptedBatchRemaining = 0;
  }

  _consumeBatchCounter(batchId) {
    if (this.acceptedBatchId && batchId === this.acceptedBatchId) {
      this.acceptedBatchRemaining = Math.max(0, this.acceptedBatchRemaining - 1);
      if (this.acceptedBatchRemaining === 0) {
        this._clearBatchAutoAccept();
      }
    }
  }

  declineIncoming() {
    const meta = this.incomingMeta;
    if (!meta) return;
    if (meta.batchId && meta.batchId === this.acceptedBatchId) {
      this._clearBatchAutoAccept();
    }
    this._sendJson({ type: 'file-decline', transferId: meta.transferId });
    this._resetIncoming();
    this._emitDirection();
    this._processNextInQueue();
  }

  cancelCurrent() {
    if (this.activeSendItem) {
      const id = this.activeSendItem.transferId;
      this.cancelledCurrent = true;
      this.sendingActive = false;
      this._unblockDrainWait();
      this._sendJson({ type: 'cancel', transferId: id });
      this._finishActiveSend(QUEUE_STATUS.CANCELLED, 'Cancelled by sender');
      this.handlers.onCancelled?.('Active transfer cancelled.');
    } else if (this.incomingMeta) {
      const id = this.incomingMeta.transferId;
      this._clearBatchAutoAccept();
      this._sendJson({ type: 'cancel', transferId: id });
      this._resetIncoming();
      this._emitDirection();
      this.handlers.onCancelled?.('Active transfer cancelled.');
      this._processNextInQueue();
    }
  }

  /**
   * Marks only any currently mid-flight transfer as Interrupted / Failed during
   * a transient mobile pause/reconnect. Keeps queued items and completed
   * Received Files completely untouched, and discards partial incoming chunks.
   */
  handleTransientPause(reason = 'Interrupted / Failed — connection paused') {
    this._clearRetryTimer();
    this.cancelledCurrent = true;
    this.sendingActive = false;
    this._unblockDrainWait();

    if (this.activeSendItem) {
      this.activeSendItem.status = QUEUE_STATUS.FAILED;
      this.activeSendItem.error = reason;
      this.activeSendItem.file = null;
      this.activeSendItem = null;
    }

    if (this.incomingMeta) {
      const meta = this.incomingMeta;
      this._clearBatchAutoAccept();
      this._resetIncoming();
      this.handlers.onReceiveComplete?.({
        meta,
        blob: null,
        verified: false,
        previewMime: '',
        reason: 'Interrupted / Failed — partial data discarded during reconnect.',
        actualHash: '',
        expectedHash: meta.sha256,
      });
    }

    this._emitQueue();
    this._emitDirection();
  }

  handleDisconnect() {
    this._clearRetryTimer();
    this.cancelledCurrent = true;
    this.sendingActive = false;
    this._unblockDrainWait();
    this._clearBatchAutoAccept();
    this._resetIncoming();

    if (this.activeSendItem) {
      this.activeSendItem.status = QUEUE_STATUS.FAILED;
      this.activeSendItem.error = 'Peer disconnected';
      this.activeSendItem.file = null;
      this.activeSendItem = null;
    }

    for (const item of this.queue) {
      if (
        item.status === QUEUE_STATUS.QUEUED ||
        item.status === QUEUE_STATUS.HASHING ||
        item.status === QUEUE_STATUS.AWAITING_CONSENT ||
        item.status === QUEUE_STATUS.SENDING
      ) {
        item.status = QUEUE_STATUS.FAILED;
        item.error = 'Peer disconnected';
        item.file = null;
      }
    }

    this._emitQueue();
    this._emitDirection();
  }

  sendText(text) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    return this._sendJson({ type: 'text', text: clean });
  }

  _handleIncomingOffer(msg) {
    // 1. If we are already receiving another file, ask sender to wait politely.
    if (this.incomingMeta) {
      this._sendJson({ type: 'busy', transferId: msg.transferId });
      return;
    }

    // 2. Simultaneous-offer tie-breaker:
    if (this.activeSendItem) {
      if (this.sendingActive || this.isHost) {
        // Already streaming binary chunks OR we are the Host -> we keep the turn.
        this._sendJson({ type: 'busy', transferId: msg.transferId });
        return;
      }
      // Joiner with pre-stream offer yields deterministically to Host's offer.
      this._yieldActiveOfferBackToQueue('Waiting for peer transfer…');
    }

    // 3. Enforce 100 MB per-file hard cap even in auto-accept batch mode.
    if (msg.size > HARD_LIMIT_BYTES) {
      this._consumeBatchCounter(msg.batchId);
      this._sendJson({ type: 'file-decline', transferId: msg.transferId });
      this.handlers.onReceiveComplete?.({
        meta: msg,
        blob: null,
        verified: false,
        reason: 'Rejected automatically: file exceeds the 100 MB per-file limit.',
        actualHash: '',
        expectedHash: msg.sha256,
      });
      this._processNextInQueue();
      return;
    }

    this.incomingMeta = msg;
    this._emitDirection();

    if (msg.batchId && msg.batchId === this.acceptedBatchId) {
      this.handlers.onAutoAcceptOffer?.(msg);
      this.acceptIncoming();
    } else {
      if (this.acceptedBatchId && msg.batchId !== this.acceptedBatchId) {
        this._clearBatchAutoAccept();
      }
      this.handlers.onIncomingOffer?.(msg);
    }
  }

  handleRawData(data) {
    // Drop stray binary chunks when not actively accepting an incoming file.
    if (isBinaryChunk(data)) {
      this._handleIncomingChunk(data);
      return;
    }

    if (typeof data !== 'string') return;
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }

    const msg = validateControlMessage(parsed);
    if (!msg) return;

    switch (msg.type) {
      case 'text':
        // Text snippets are always instant & unblocked.
        this.handlers.onText?.(msg.text);
        break;
      case 'file-offer':
        this._handleIncomingOffer(msg);
        break;
      case 'file-accept':
        // Strict transferId guard: ignore stale/mismatched accept
        if (
          this.activeSendItem &&
          this.activeSendItem.transferId === msg.transferId &&
          !this.sendingActive
        ) {
          this._startSendingChunks();
        }
        break;
      case 'file-decline':
        if (this.activeSendItem && this.activeSendItem.transferId === msg.transferId) {
          const name = this.activeSendItem.name;
          this._finishActiveSend(QUEUE_STATUS.DECLINED, 'Declined by peer');
          this.handlers.onDeclined?.(`Peer declined "${name}". Moving to next queued item.`);
        }
        break;
      case 'busy':
        if (
          this.activeSendItem &&
          this.activeSendItem.transferId === msg.transferId &&
          !this.sendingActive
        ) {
          this._yieldActiveOfferBackToQueue('Peer busy — queued to retry');
          this._clearRetryTimer();
          this.retryTimer = globalThis.setTimeout?.(() => {
            this.retryTimer = null;
            this._processNextInQueue();
          }, 1500);
        }
        break;
      case 'cancel':
        if (this.activeSendItem && this.activeSendItem.transferId === msg.transferId) {
          const name = this.activeSendItem.name;
          this.cancelledCurrent = true;
          this._finishActiveSend(QUEUE_STATUS.CANCELLED, 'Cancelled by peer');
          this.handlers.onCancelled?.(`Peer cancelled "${name}".`);
        } else if (this.incomingMeta && this.incomingMeta.transferId === msg.transferId) {
          this._consumeBatchCounter(this.incomingMeta.batchId);
          this._resetIncoming();
          this._emitDirection();
          this.handlers.onCancelled?.('Peer cancelled the incoming transfer.');
          this._processNextInQueue();
        }
        // Mismatched transferId is silently ignored.
        break;
      case 'done':
        if (this.incomingMeta && this.incomingMeta.transferId === msg.transferId) {
          this._finalizeIncoming(msg);
        }
        // Mismatched transferId is silently ignored.
        break;
    }
  }

  async _startSendingChunks() {
    const item = this.activeSendItem;
    if (!item || !item.file) return;

    this.sendingActive = true;
    this.cancelledCurrent = false;
    item.status = QUEUE_STATUS.SENDING;
    this._emitQueue();
    this._emitDirection();

    const dataChannel = this.signaling.getDataChannel();
    const maxMessageSize = this.signaling.getMaxMessageSize?.() ?? 0;
    const chunkSize = computeSafeChunkSize(maxMessageSize);

    let offset = 0;
    let lastEmitMs = 0;
    let lastPct = -1;

    try {
      while (offset < item.file.size) {
        if (this.cancelledCurrent || this.activeSendItem !== item) return;

        // Bounded 2 MB read-ahead window eliminates per-chunk async disk/IPC stalls
        const windowEnd = Math.min(item.file.size, offset + READ_WINDOW_BYTES);
        const windowBuffer = await item.file.slice(offset, windowEnd).arrayBuffer();
        let innerOffset = 0;

        while (innerOffset < windowBuffer.byteLength) {
          if (this.cancelledCurrent || this.activeSendItem !== item) return;

          if (dataChannel && dataChannel.bufferedAmount > BUFFERED_HIGH_WATER_MARK) {
            await waitForBufferDrain(
              dataChannel,
              () => this.cancelledCurrent || this.activeSendItem !== item,
              (fn) => {
                this._abortDrainWait = fn;
              },
            );
            if (this.cancelledCurrent || this.activeSendItem !== item) return;
          }

          const end = Math.min(windowBuffer.byteLength, innerOffset + chunkSize);
          const chunk = windowBuffer.slice(innerOffset, end);
          const ok = this.signaling.send(chunk);
          if (!ok) {
            this.handleDisconnect();
            return;
          }

          innerOffset = end;
          offset += chunk.byteLength;
          item.progressBytes = offset;

          // Throttle progress DOM updates (~100 ms or ~1%) to keep loop blazing fast
          const now = Date.now();
          const pct = item.size > 0 ? Math.min(100, Math.round((offset / item.size) * 100)) : 100;
          if (offset >= item.size || now - lastEmitMs >= PROGRESS_THROTTLE_MS || pct > lastPct) {
            lastEmitMs = now;
            lastPct = pct;
            this.handlers.onProgress?.({
              direction: 'send',
              name: item.name,
              bytes: offset,
              total: item.size,
            });
          }
        }
      }

      if (this.cancelledCurrent || this.activeSendItem !== item) return;

      this._sendJson({
        type: 'done',
        transferId: item.transferId,
        totalBytes: item.size,
        sha256: item.sha256,
      });

      this.handlers.onSendComplete?.({
        name: item.name,
        size: item.size,
        sha256: item.sha256,
      });
      this._finishActiveSend(QUEUE_STATUS.SENT);
    } catch (err) {
      if (!this.cancelledCurrent && this.activeSendItem === item) {
        this._finishActiveSend(QUEUE_STATUS.FAILED, err?.message || 'Transfer interrupted');
      }
    }
  }

  _handleIncomingChunk(data) {
    if (!this.acceptingIncoming || !this.incomingMeta) return;

    const buffer =
      data instanceof ArrayBuffer
        ? data
        : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

    if (this.incomingBytes + buffer.byteLength > HARD_LIMIT_BYTES) {
      const meta = this.incomingMeta;
      this._consumeBatchCounter(meta.batchId);
      this._resetIncoming();
      this._emitDirection();
      this._sendJson({ type: 'cancel', transferId: meta.transferId });
      this.handlers.onReceiveComplete?.({
        meta,
        blob: null,
        verified: false,
        reason: 'Incoming file exceeded the 100 MB safety limit and was discarded.',
        actualHash: '',
        expectedHash: meta.sha256,
      });
      this._processNextInQueue();
      return;
    }

    this.incomingChunks.push(buffer);
    this.incomingBytes += buffer.byteLength;

    const now = Date.now();
    const total = this.incomingMeta.size;
    const pct = total > 0 ? Math.min(100, Math.round((this.incomingBytes / total) * 100)) : 100;
    if (
      this.incomingBytes >= total ||
      now - (this._lastRxEmitMs || 0) >= PROGRESS_THROTTLE_MS ||
      pct > (this._lastRxPct ?? -1)
    ) {
      this._lastRxEmitMs = now;
      this._lastRxPct = pct;
      this.handlers.onProgress?.({
        direction: 'receive',
        name: this.incomingMeta.name,
        bytes: this.incomingBytes,
        total,
      });
    }
  }

  async _finalizeIncoming(doneMsg) {
    const meta = this.incomingMeta;
    if (!meta || !this.acceptingIncoming) return;

    const chunks = this.incomingChunks;
    const receivedBytes = this.incomingBytes;
    const expectedSize = meta.size;
    const expectedHash = doneMsg.sha256 || meta.sha256;

    // Immediately release references on engine state before async hashing.
    this._resetIncoming();
    this._consumeBatchCounter(meta.batchId);
    this._emitDirection();

    if (receivedBytes !== expectedSize || receivedBytes !== doneMsg.totalBytes) {
      this.handlers.onReceiveComplete?.({
        meta,
        blob: null,
        verified: false,
        reason: `Byte count mismatch (received ${receivedBytes}, expected ${expectedSize}). File discarded.`,
        actualHash: '',
        expectedHash,
      });
      this._processNextInQueue();
      return;
    }

    // Separate hash phase visibly from network transfer phase
    this.handlers.onVerifying?.(meta);
    await yieldOneFrame();

    let blob = new Blob(chunks, { type: meta.mime });
    let actualHash = '';
    let previewMime = '';
    try {
      const merged = await blob.arrayBuffer();
      actualHash = await computeSha256Hex(merged);
      previewMime = getSafePreviewMime(meta.mime, receivedBytes, new Uint8Array(merged, 0, Math.min(12, merged.byteLength)));
      if (previewMime) {
        // Rebuild Blob with the verified raster MIME type (never trust peer MIME blindly)
        blob = new Blob([merged], { type: previewMime });
      }
    } catch (err) {
      blob = null;
      this.handlers.onReceiveComplete?.({
        meta,
        blob: null,
        verified: false,
        previewMime: '',
        reason: err?.message || 'Could not compute SHA-256 checksum. File discarded.',
        actualHash: '',
        expectedHash,
      });
      this._processNextInQueue();
      return;
    }

    const hashMatches = Boolean(expectedHash && actualHash === expectedHash);
    this.handlers.onReceiveComplete?.({
      meta,
      blob: hashMatches ? blob : null,
      verified: hashMatches,
      previewMime: hashMatches ? previewMime : '', // Never preview failed/mismatched files
      reason: hashMatches
        ? 'SHA-256 checksum matches exactly.'
        : 'SHA-256 integrity mismatch! Corrupted file was discarded and blocked from saving.',
      actualHash,
      expectedHash,
    });

    // After receiving completes, automatically flush any queued outgoing files!
    this._processNextInQueue();
  }

  _resetIncoming() {
    this.incomingMeta = null;
    this.incomingChunks = [];
    this.incomingBytes = 0;
    this.acceptingIncoming = false;
  }

  reset() {
    this._clearRetryTimer();
    this.cancelledCurrent = true;
    this.sendingActive = false;
    this.activeSendItem = null;
    this.queue = [];
    this._clearBatchAutoAccept();
    this._resetIncoming();
    this._emitQueue();
    this._emitDirection();
  }
}
