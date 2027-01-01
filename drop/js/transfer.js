import {
  BUFFERED_HIGH_WATER_MARK,
  BUFFERED_LOW_WATER_MARK,
  CHUNK_SIZE,
  HARD_LIMIT_BYTES,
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
 * (50-100 MB) stay responsive and do not crash mobile browsers.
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
      // Fallback polling below handles browsers without bufferedamountlow.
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

export class TransferEngine {
  constructor(signaling, handlers = {}) {
    this.signaling = signaling;
    this.handlers = handlers;

    this.outboundFile = null;
    this.outboundMeta = null;
    this.sendingActive = false;
    this.cancelled = false;

    this.incomingMeta = null;
    this.incomingChunks = [];
    this.incomingBytes = 0;
    this.acceptingIncoming = false;
  }

  _sendJson(obj) {
    return this.signaling.send(JSON.stringify(obj));
  }

  async offerFile(file) {
    if (!file) return;
    if (file.size > HARD_LIMIT_BYTES) {
      this.handlers.onError?.('File exceeds the 100 MB limit for in-browser P2P transfers.');
      return;
    }

    this.reset();
    this.handlers.onStatus?.('Hashing file (SHA-256)…');

    let sha256 = '';
    try {
      const fullBuffer = await file.arrayBuffer();
      sha256 = await computeSha256Hex(fullBuffer);
    } catch (err) {
      this.handlers.onError?.(
        err?.message || 'Could not compute SHA-256 integrity hash for this file.',
      );
      return;
    }

    const meta = {
      type: 'offer',
      id: `f-${Date.now()}`,
      name: sanitizeFileName(file.name),
      size: file.size,
      mime: sanitizeMimeType(file.type),
      sha256,
    };

    this.outboundFile = file;
    this.outboundMeta = meta;

    const sent = this._sendJson(meta);
    if (!sent) {
      this.reset();
      this.handlers.onError?.('Could not send file offer. Peer may have disconnected.');
      return;
    }

    this.handlers.onOfferSent?.(meta);
  }

  acceptIncoming() {
    if (!this.incomingMeta) return;
    this.acceptingIncoming = true;
    this.incomingChunks = [];
    this.incomingBytes = 0;
    this.cancelled = false;
    this._sendJson({ type: 'accept' });
    this.handlers.onProgress?.({
      direction: 'receive',
      name: this.incomingMeta.name,
      bytes: 0,
      total: this.incomingMeta.size,
    });
  }

  declineIncoming() {
    this._sendJson({ type: 'decline' });
    this.reset();
  }

  cancel() {
    this.cancelled = true;
    this.sendingActive = false;
    this._sendJson({ type: 'cancel' });
    this.reset();
    this.handlers.onCancelled?.('Transfer cancelled.');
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
        this.reset();
        this.incomingMeta = msg;
        this.handlers.onIncomingOffer?.(msg);
        break;
      case 'accept':
        if (this.outboundFile && this.outboundMeta && !this.sendingActive) {
          this._startSendingChunks();
        }
        break;
      case 'decline':
        this.reset();
        this.handlers.onDeclined?.('Receiver declined the file.');
        break;
      case 'cancel':
        this.cancelled = true;
        this.sendingActive = false;
        this.reset();
        this.handlers.onCancelled?.('The other peer cancelled the transfer.');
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
    const file = this.outboundFile;
    const meta = this.outboundMeta;
    if (!file || !meta) return;

    this.sendingActive = true;
    this.cancelled = false;
    const dataChannel = this.signaling.getDataChannel();

    let offset = 0;
    try {
      while (offset < file.size) {
        if (this.cancelled) return;

        await waitForBufferDrain(dataChannel, () => this.cancelled);
        if (this.cancelled) return;

        const slice = file.slice(offset, offset + CHUNK_SIZE);
        const chunkBuffer = await slice.arrayBuffer();
        const ok = this.signaling.send(chunkBuffer);
        if (!ok) {
          throw new Error('Peer disconnected mid-transfer.');
        }

        offset += chunkBuffer.byteLength;
        this.handlers.onProgress?.({
          direction: 'send',
          name: meta.name,
          bytes: offset,
          total: meta.size,
        });
      }

      if (this.cancelled) return;

      this._sendJson({
        type: 'done',
        totalBytes: file.size,
        sha256: meta.sha256,
      });

      this.handlers.onSendComplete?.(meta);
    } catch (err) {
      if (!this.cancelled) {
        this.handlers.onError?.(err?.message || 'Transfer interrupted.');
      }
    } finally {
      this.sendingActive = false;
      this.outboundFile = null;
      this.outboundMeta = null;
    }
  }

  _handleIncomingChunk(data) {
    if (!this.acceptingIncoming || !this.incomingMeta || this.cancelled) return;

    const buffer =
      data instanceof ArrayBuffer
        ? data
        : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);

    if (this.incomingBytes + buffer.byteLength > HARD_LIMIT_BYTES) {
      this.cancel();
      this.handlers.onError?.('Incoming file exceeded the 100 MB safety limit.');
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
    this.reset();

    if (receivedBytes !== expectedSize || receivedBytes !== doneMsg.totalBytes) {
      this.handlers.onReceiveComplete?.({
        meta,
        blob: null,
        verified: false,
        reason: `Byte count mismatch (received ${receivedBytes}, expected ${expectedSize}). File may be truncated.`,
        actualHash: '',
        expectedHash,
      });
      return;
    }

    const blob = new Blob(chunks, { type: meta.mime });
    let actualHash = '';
    try {
      const merged = await blob.arrayBuffer();
      actualHash = await computeSha256Hex(merged);
    } catch (err) {
      this.handlers.onReceiveComplete?.({
        meta,
        blob: null,
        verified: false,
        reason: err?.message || 'Could not compute SHA-256 checksum to verify this file.',
        actualHash: '',
        expectedHash,
      });
      return;
    }

    const hashMatches = Boolean(expectedHash && actualHash === expectedHash);
    this.handlers.onReceiveComplete?.({
      meta,
      blob: hashMatches ? blob : null, // Do NOT expose corrupted files for saving!
      verified: hashMatches,
      reason: hashMatches
        ? 'SHA-256 checksum matches exactly. Safe to save.'
        : 'SHA-256 integrity mismatch! This file may be corrupted or altered and was blocked from saving.',
      actualHash,
      expectedHash,
    });
  }

  reset() {
    this.outboundFile = null;
    this.outboundMeta = null;
    this.sendingActive = false;
    this.incomingMeta = null;
    this.incomingChunks = [];
    this.incomingBytes = 0;
    this.acceptingIncoming = false;
  }
}
