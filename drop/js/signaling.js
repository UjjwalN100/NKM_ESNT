import { CONNECT_TIMEOUT_MS, PEER_ID_PREFIX } from './state.js';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

/**
 * Isolated signaling adapter backed by PeerJS free cloud broker.
 * Swap this single module later to move to a self-hosted WebSocket signaling server.
 */
export class SignalingClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.peer = null;
    this.conn = null;
    this.connectTimer = null;
    this.destroyed = false;
  }

  _emit(name, payload) {
    if (this.destroyed) return;
    const fn = this.handlers[name];
    if (typeof fn === 'function') fn(payload);
  }

  _clearTimer() {
    if (this.connectTimer) {
      window.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  _ensurePeerLib() {
    if (typeof window.Peer !== 'function') {
      throw new Error(
        'Signaling library failed to load. Check your internet connection and reload the page.',
      );
    }
  }

  _attachConnection(conn) {
    this.conn = conn;
    this._clearTimer();

    this.connectTimer = window.setTimeout(() => {
      if (!this.conn || !this.conn.open) {
        this._emit(
          'onError',
          'Connection timed out. A strict firewall or symmetric NAT may be blocking direct P2P.',
        );
        this.destroy();
      }
    }, CONNECT_TIMEOUT_MS);

    conn.on('open', () => {
      this._clearTimer();
      this._emit('onConnected', conn);
    });

    conn.on('data', (data) => {
      this._emit('onData', data);
    });

    conn.on('close', () => {
      this._clearTimer();
      this._emit('onClose');
    });

    conn.on('error', () => {
      this._clearTimer();
      this._emit('onError', 'Peer connection error. Try starting a new session.');
    });
  }

  /**
   * Sender: registers roomCode on the broker and waits for a receiver to connect.
   */
  host(roomCode) {
    this.destroy();
    this.destroyed = false;
    this._ensurePeerLib();

    const fullId = `${PEER_ID_PREFIX}${roomCode}`;
    const peer = new window.Peer(fullId, { config: ICE_CONFIG });
    this.peer = peer;

    peer.on('open', () => {
      this._emit('onReady', roomCode);
    });

    peer.on('connection', (conn) => {
      // Single 1-to-1 drop session: reject extra concurrent peers.
      if (this.conn && this.conn.open) {
        conn.close();
        return;
      }
      this._attachConnection(conn);
    });

    peer.on('error', (err) => {
      this._clearTimer();
      const type = err?.type || '';
      if (type === 'unavailable-id') {
        this._emit('onIdTaken');
      } else if (type === 'network' || type === 'server-error' || type === 'socket-error') {
        this._emit(
          'onError',
          'Could not reach the signaling broker. Check your connection and try again.',
        );
      } else {
        this._emit('onError', 'Signaling error occurred while hosting the room.');
      }
    });
  }

  /**
   * Receiver: connects directly to the sender's registered roomCode.
   */
  join(roomCode) {
    this.destroy();
    this.destroyed = false;
    this._ensurePeerLib();

    const peer = new window.Peer(undefined, { config: ICE_CONFIG });
    this.peer = peer;

    peer.on('open', () => {
      const targetId = `${PEER_ID_PREFIX}${roomCode}`;
      const conn = peer.connect(targetId, { reliable: true, serialization: 'raw' });
      this._attachConnection(conn);
    });

    peer.on('error', (err) => {
      this._clearTimer();
      const type = err?.type || '';
      if (type === 'peer-unavailable') {
        this._emit('onError', 'Code not found or sender already left. Double-check the code.');
      } else if (type === 'network' || type === 'server-error' || type === 'socket-error') {
        this._emit(
          'onError',
          'Could not reach the signaling broker. Check your connection and try again.',
        );
      } else {
        this._emit('onError', 'Could not establish a peer connection. Try again.');
      }
    });
  }

  send(payload) {
    if (!this.conn || !this.conn.open) return false;
    try {
      this.conn.send(payload);
      return true;
    } catch {
      return false;
    }
  }

  getDataChannel() {
    return this.conn?.dataChannel || null;
  }

  destroy() {
    this.destroyed = true;
    this._clearTimer();
    try {
      if (this.conn) this.conn.close();
    } catch {
      // Ignore close errors.
    }
    try {
      if (this.peer) this.peer.destroy();
    } catch {
      // Ignore destroy errors.
    }
    this.conn = null;
    this.peer = null;
  }
}
