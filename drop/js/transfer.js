import {
  BUFFERED_HIGH_WATER_MARK,
  BUFFERED_LOW_WATER_MARK,
  CHUNK_SIZE,
  HARD_LIMIT_BYTES,
  QUEUE_STATUS,
} from './state.js';
import {
  computeSha256Hex,
  sanitizeFileName,
  sanitizeMimeType,
  validateControlMessage,
} from './security.js';

function isBinaryChunk(data) {
  return data instanceof ArrayBuffer || ArrayBuffer.isView(data);
}

/**
 * Waits briefly when the underlying SCTP buffer fills up so large transfers
 * stay responsive and do not crash mobile browsers.
 */
function waitForBufferDrain(dataChannel, isCancelled) {
  return new Promise((resolve) => {
    if (!dataChannel || dataChannel.bufferedAmount <= BUFFERED_HIGH_WATER_MARK) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      dataChannel.removeEventListener?.('bufferedamountlow', finish);
      resolve();
    };

    try {
      dataChannel.bufferedAmountLowThreshold = BUFFERED_LOW_WATER_MARK;
      dataChannel.addEventListener?.('bufferedamountlow', finish, { once: true });
    } catch {
      // Fallback polling handles browsers without bufferedamountlow.
    }

    const poll = () => {
      if (settled || isCancelled() || dataChannel.bufferedAmount <= BUFFERED_HIGH_WATER_MARK) {
        finish();
        return;
      }
      window.setTimeout(poll, 25);
    };
    window.setTimeout(poll, 25);
  });
}

let queueCounter = 0;
function nextQueueId() {
  queueCounter += 1;
  return `q-${Date.now()}-${queueCounter}`;
}

let batchCounter = 0;
function nextBatchId() {
  batchCounter += 1;
  return `b-${Date.now()}-${batchCounter}`;
}

export class TransferEngine {
  constructor(signaling, handlers = {}) {
    this.signaling = signaling;
    this.handlers = handlers;

    // Sender sequential queue state
    this.queue = [];
    this.activeSendItem = null;
    this.processingQueue = false;
    this.sendingActive = false;
    this.cancelledCurrent = false;

    // Receiver state
    this.incomingMeta = null;
    this.incomingChunks = [];
    this.incomingBytes = 0;
    this.acceptingIncoming = false;

    // Optional receiver batch auto-accept state (resets after batch finishes)
    this.acceptedBatchId = '';
    this.acceptedBatchRemaining = 0;
  }

  _sendJson(obj) {
    return this.signaling.send(JSON.stringify(obj));
  }

  _emitQueue() {
    const snapshot = this.queue.map((item) => ({
      id: item.id,
      name: item.name,
      size: item.size,
      status: item.status,
      progressBytes: item.progressBytes,
      sha256: item.sha256,
      error: item.error,
    }));
    this.handlers.onQueueUpdate?.(snapshot);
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
      const entry = {
        id: nextQueueId(),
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
      };
      this.queue.push(entry);
    }

    this._emitQueue();
    if (!this.processingQueue) {
      this._processNextInQueue();
    }
  }

  removeQueued(id) {
    const idx = this.queue.findIndex(
      (item) => item.id === id && item.status === QUEUE_STATUS.QUEUED,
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
    if (this.activeSendItem) return;

    const next = this.queue.find((item) => item.status === QUEUE_STATUS.QUEUED);
    if (!next) {
      this.processingQueue = false;
      this.handlers.onQueueIdle?.();
      return;
    }

    this.processingQueue = true;
    this.activeSendItem = next;
    this.cancelledCurrent = false;

    if (next.size > HARD_LIMIT_BYTES) {
      next.status = QUEUE_STATUS.FAILED;
      next.error = 'File exceeds 100 MB limit.';
      this.activeSendItem = null;
      this._emitQueue();
      this._processNextInQueue();
      return;
    }

    next.status = QUEUE_STATUS.HASHING;
    this._emitQueue();
    this.handlers.onStatus?.(`Hashing "${next.name}" (SHA-256)…`);

    let sha256 = '';
    try {
      const fullBuffer = await next.file.arrayBuffer();
      sha256 = await computeSha256Hex(fullBuffer);
    } catch (err) {
      next.status = QUEUE_STATUS.FAILED;
      next.error = err?.message || 'Could not compute SHA-256 hash.';
      next.file = null;
      this.activeSendItem = null;
      this._emitQueue();
      this._processNextInQueue();
      return;
    }

    // If cancelled or disconnected while hashing, abort cleanly.
    if (this.cancelledCurrent || this.activeSendItem !== next) {
      return;
    }

    next.sha256 = sha256;
    const meta = {
      type: 'offer',
      id: next.id,
      name: next.name,
      size: next.size,
      mime: next.mime,
      sha256,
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
    this._processNextInQueue();
  }

  acceptIncoming() {
    if (!this.incomingMeta) return;
    this.acceptingIncoming = true;
    this.incomingChunks = [];
    this.incomingBytes = 0;
    this._sendJson({ type: 'accept' });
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
    if (meta?.batchId && meta.batchId === this.acceptedBatchId) {
      this._clearBatchAutoAccept();
    }
    this._sendJson({ type: 'decline' });
    this._resetIncoming();
  }

  cancelCurrent() {
    this.cancelledCurrent = true;
    this.sendingActive = false;
    this._sendJson({ type: 'cancel' });

    if (this.activeSendItem) {
      this._finishActiveSend(QUEUE_STATUS.CANCELLED, 'Cancelled by sender');
    } else if (this.incomingMeta) {
      this._clearBatchAutoAccept();
      this._resetIncoming();
    }

    this.handlers.onCancelled?.('Active transfer cancelled.');
  }

  handleDisconnect() {
    this.cancelledCurrent = true;
    this.sendingActive = false;
    this.processingQueue = false;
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
  }

  sendText(text) {
    const clean = String(text || '').trim();
    if (!clean) return false;
    return this._sendJson({ type: 'text', text: clean });
  }

  handleRawData(data) {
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
      case 'offer':
        this._resetIncoming();
        // Enforce 100 MB per-file hard limit even during auto-accept batch mode
        if (msg.size > HARD_LIMIT_BYTES) {
          this._consumeBatchCounter(msg.batchId);
          this._sendJson({ type: 'decline' });
          this.handlers.onReceiveComplete?.({
            meta: msg,
            blob: null,
            verified: false,
            reason: 'Rejected automatically: file exceeds the 100 MB per-file limit.',
            actualHash: '',
            expectedHash: msg.sha256,
          });
          return;
        }
        this.incomingMeta = msg;
        if (msg.batchId && msg.batchId === this.acceptedBatchId) {
          this.handlers.onAutoAcceptOffer?.(msg);
          this.acceptIncoming();
        } else {
          // A different batch or standalone file resets any prior batch grant
          if (this.acceptedBatchId && msg.batchId !== this.acceptedBatchId) {
            this._clearBatchAutoAccept();
          }
          this.handlers.onIncomingOffer?.(msg);
        }
        break;
      case 'accept':
        if (this.activeSendItem && !this.sendingActive) {
          this._startSendingChunks();
        }
        break;
      case 'decline':
        if (this.activeSendItem) {
          const name = this.activeSendItem.name;
          this._finishActiveSend(QUEUE_STATUS.DECLINED, 'Declined by receiver');
          this.handlers.onDeclined?.(`Receiver declined "${name}". Moving to next item.`);
        }
        break;
      case 'cancel':
        if (this.activeSendItem) {
          const name = this.activeSendItem.name;
          this.cancelledCurrent = true;
          this._finishActiveSend(QUEUE_STATUS.CANCELLED, 'Cancelled by receiver');
          this.handlers.onCancelled?.(`Receiver cancelled "${name}". Moving to next item.`);
        } else if (this.incomingMeta) {
          this._consumeBatchCounter(this.incomingMeta.batchId);
          this._resetIncoming();
          this.handlers.onCancelled?.('Sender cancelled the active transfer.');
        }
        break;
      case 'done':
        this._finalizeIncoming(msg);
        break;
      case 'text':
        this.handlers.onText?.(msg.text);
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

    const dataChannel = this.signaling.getDataChannel();
    let offset = 0;

    try {
      while (offset < item.file.size) {
        if (this.cancelledCurrent || this.activeSendItem !== item) return;

        await waitForBufferDrain(dataChannel, () => this.cancelledCurrent);
        if (this.cancelledCurrent || this.activeSendItem !== item) return;

        const slice = item.file.slice(offset, offset + CHUNK_SIZE);
        const chunkBuffer = await slice.arrayBuffer();
        const ok = this.signaling.send(chunkBuffer);
        if (!ok) {
          this.handleDisconnect();
          return;
        }

        offset += chunkBuffer.byteLength;
        item.progressBytes = offset;
        this.handlers.onProgress?.({
          direction: 'send',
          name: item.name,
          bytes: offset,
          total: item.size,
        });
      }

      if (this.cancelledCurrent || this.activeSendItem !== item) return;

      this._sendJson({
        type: 'done',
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
      this._sendJson({ type: 'cancel' });
      this.handlers.onReceiveComplete?.({
        meta,
        blob: null,
        verified: false,
        reason: 'Incoming file exceeded the 100 MB safety limit and was discarded.',
        actualHash: '',
        expectedHash: meta.sha256,
      });
      return;
    }

    this.incomingChunks.push(buffer);
    this.incomingBytes += buffer.byteLength;

    this.handlers.onProgress?.({
      direction: 'receive',
      name: this.incomingMeta.name,
      bytes: this.incomingBytes,
      total: this.incomingMeta.size,
    });
  }

  async _finalizeIncoming(doneMsg) {
    const meta = this.incomingMeta;
    if (!meta || !this.acceptingIncoming) return;

    const chunks = this.incomingChunks;
    const receivedBytes = this.incomingBytes;
    const expectedSize = meta.size;
    const expectedHash = doneMsg.sha256 || meta.sha256;

    // Immediately release references on engine state.
    this._resetIncoming();
    this._consumeBatchCounter(meta.batchId);

    if (receivedBytes !== expectedSize || receivedBytes !== doneMsg.totalBytes) {
      this.handlers.onReceiveComplete?.({
        meta,
        blob: null, // Discard corrupt/truncated data immediately
        verified: false,
        reason: `Byte count mismatch (received ${receivedBytes}, expected ${expectedSize}). File discarded.`,
        actualHash: '',
        expectedHash,
      });
      return;
    }

    let blob = new Blob(chunks, { type: meta.mime });
    let actualHash = '';
    try {
      const merged = await blob.arrayBuffer();
      actualHash = await computeSha256Hex(merged);
    } catch (err) {
      blob = null;
      this.handlers.onReceiveComplete?.({
        meta,
        blob: null,
        verified: false,
        reason: err?.message || 'Could not compute SHA-256 checksum. File discarded.',
        actualHash: '',
        expectedHash,
      });
      return;
    }

    const hashMatches = Boolean(expectedHash && actualHash === expectedHash);
    this.handlers.onReceiveComplete?.({
      meta,
      blob: hashMatches ? blob : null, // Discard corrupt Blob immediately
      verified: hashMatches,
      reason: hashMatches
        ? 'SHA-256 checksum matches exactly.'
        : 'SHA-256 integrity mismatch! Corrupted file was discarded and blocked from saving.',
      actualHash,
      expectedHash,
    });
  }

  _resetIncoming() {
    this.incomingMeta = null;
    this.incomingChunks = [];
    this.incomingBytes = 0;
    this.acceptingIncoming = false;
  }

  reset() {
    this.cancelledCurrent = true;
    this.sendingActive = false;
    this.processingQueue = false;
    this.activeSendItem = null;
    this.queue = [];
    this._clearBatchAutoAccept();
    this._resetIncoming();
    this._emitQueue();
  }
}
