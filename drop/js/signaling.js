import { CONNECT_TIMEOUT_MS, PEER_ID_PREFIX } from './state.js';

const ICE_CONFIG = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
  ],
};

export const HEARTBEAT_INTERVAL_MS = 5000; // 5s keep-alive ping
export const ICE_DISCONNECT_GRACE_MS = 35000; // 35s grace window for mobile screen auto-lock / NAT blips

function parseSignalingControlPacket(data) {
  if (typeof data !== 'string' || data.length > 64) return null;
  if (!data.includes('"ping"') && !data.includes('"pong"') && !data.includes('"bye"')) {
    return null;
  }
  try {
    const parsed = JSON.parse(data);
    if (
      parsed &&
      (parsed.type === 'ping' || parsed.type === 'pong' || parsed.type === 'bye')
    ) {
      return parsed.type;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Isolated signaling adapter backed by PeerJS free cloud broker.
 * Includes:
 * 1. Strict active-connection identity guards (stale events never kill a live session).
 * 2. 5s DataChannel ping/pong keep-alive heartbeat + broker auto-reconnect.
 * 3. 35s transient ICE 'disconnected' grace window for mobile screen auto-lock.
 * 4. Explicit 'bye' packet for instant clean disconnect.
 * 5. Wake-up recovery helper (peer.reconnect + pc.restartIce when supported).
 */
export class SignalingClient {
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.peer = null;
    this.conn = null;
    this.connectTimer = null;
    this.heartbeatTimer = null;
    this.iceGraceTimer = null;
    this.reconnecting = false;
    this.destroyed = false;
    this.lastHeartbeatAt = 0;
    this._boundIceListener = null;
    this._boundPc = null;
  }

  _emit(name, payload) {
    if (this.destroyed) return;
    const fn = this.handlers[name];
    if (typeof fn === 'function') fn(payload);
  }

  _clearConnectTimer() {
    if (this.connectTimer) {
      globalThis.clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  _clearHeartbeat() {
    if (this.heartbeatTimer) {
      globalThis.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  _clearIceGraceTimer() {
    if (this.iceGraceTimer) {
      globalThis.clearTimeout(this.iceGraceTimer);
      this.iceGraceTimer = null;
    }
  }

  _detachIceListener() {
    if (this._boundPc && this._boundIceListener) {
      try {
        this._boundPc.removeEventListener('iceconnectionstatechange', this._boundIceListener);
      } catch {
        // Ignore cleanup errors.
      }
    }
    this._boundPc = null;
    this._boundIceListener = null;
  }

  _startHeartbeat(conn) {
    this._clearHeartbeat();
    this.lastHeartbeatAt = Date.now();
    this.heartbeatTimer = globalThis.setInterval(() => {
      if (this.destroyed || this.conn !== conn || !conn.open) {
        this._clearHeartbeat();
        return;
      }
      try {
        conn.send(JSON.stringify({ type: 'ping' }));
      } catch (err) {
        console.debug?.('[NKM Drop] heartbeat send failed:', err?.message || err);
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  /**
   * Called on tab/screen wake-up (visibilitychange -> 'visible').
   * Reconnects the PeerJS signaling socket if needed and tries pc.restartIce()
   * when ICE is transiently disconnected or failed.
   */
  attemptRecovery() {
    if (this.destroyed) return false;
    let attempted = false;

    try {
      if (this.peer && !this.peer.destroyed && this.peer.disconnected) {
        this.peer.reconnect();
        attempted = true;
      }
    } catch {
      // Ignore broker reconnect errors.
    }

    const pc = this.conn?.peerConnection;
    if (pc) {
      const state = pc.iceConnectionState;
      if (state === 'disconnected' || state === 'failed') {
        try {
          if (typeof pc.restartIce === 'function') {
            pc.restartIce();
            attempted = true;
          }
        } catch {
          // Older browsers may not support restartIce().
        }
      }
    }

    // Also send an immediate ping to nudge NAT mappings awake after screen unlock.
    if (this.conn && this.conn.open) {
      try {
        this.conn.send(JSON.stringify({ type: 'ping' }));
        attempted = true;
      } catch {
        // Ignore transient send error.
      }
    }

    return attempted;
  }

  _handleIceState(conn, state) {
    if (this.destroyed || this.conn !== conn) return;

    if (state === 'connected' || state === 'completed') {
      this._clearIceGraceTimer();
      if (this.reconnecting) {
        this.reconnecting = false;
        this._emit('onReconnected');
      }
      return;
    }

    if (state === 'disconnected' || state === 'failed') {
      // Nudge ICE recovery immediately if supported
      const pc = conn.peerConnection;
      if (pc && typeof pc.restartIce === 'function') {
        try {
          pc.restartIce();
        } catch {
          // Ignore unsupported browser errors.
        }
      }

      if (this.iceGraceTimer) return; // Grace timer already running
      this.reconnecting = true;
      this._emit('onReconnecting');

      this.iceGraceTimer = globalThis.setTimeout(() => {
        this.iceGraceTimer = null;
        if (this.destroyed || this.conn !== conn) return;
        const currentIce = conn.peerConnection?.iceConnectionState;
        if (currentIce === 'connected' || currentIce === 'completed') {
          this.reconnecting = false;
          this._emit('onReconnected');
          return;
        }
        this._clearHeartbeat();
        this._emit('onClose', 'Connection paused too long. Tap "Reconnect to Room" to resume.');
      }, ICE_DISCONNECT_GRACE_MS);
      return;
    }

    if (state === 'closed') {
      this._clearIceGraceTimer();
      this._clearHeartbeat();
      this._emit('onClose', 'The other peer closed the room.');
    }
  }

  _ensurePeerLib() {
    if (typeof window.Peer !== 'function') {
      throw new Error(
        'Signaling library failed to load. Check your internet connection and reload the page.',
      );
    }
  }

  _attachPeerReconnect(peer) {
    peer.on('disconnected', () => {
      if (this.destroyed || this.peer !== peer) return;
      try {
        if (!peer.destroyed) {
          peer.reconnect();
        }
      } catch {
        // Broker reconnect failed; direct P2P DataChannel may still stay alive.
      }
    });
  }

  _attachConnection(conn) {
    // Reject extra incoming/duplicate connections while one is active or connecting
    if (this.conn && this.conn !== conn) {
      try {
        conn.close();
      } catch {
        // Ignore close errors.
      }
      return false;
    }

    this.conn = conn;
    this.reconnecting = false;
    this._clearConnectTimer();
    this._clearIceGraceTimer();
    this._clearHeartbeat();
    this._detachIceListener();

    this.connectTimer = globalThis.setTimeout(() => {
      if (this.conn !== conn) return;
      if (!conn.open) {
        this._emit(
          'onError',
          'Connection timed out. A strict firewall or symmetric NAT may be blocking direct P2P.',
        );
        this.destroy();
      }
    }, CONNECT_TIMEOUT_MS);

    conn.on('open', () => {
      if (this.conn !== conn) return;
      this._clearConnectTimer();
      this._clearIceGraceTimer();
      this.reconnecting = false;
      this._startHeartbeat(conn);

      const pc = conn.peerConnection;
      if (pc && typeof pc.addEventListener === 'function') {
        this._boundPc = pc;
        this._boundIceListener = () => this._handleIceState(conn, pc.iceConnectionState);
        pc.addEventListener('iceconnectionstatechange', this._boundIceListener);
      }

      this._emit('onConnected', conn);
    });

    conn.on('iceStateChanged', (state) => {
      if (this.conn !== conn) return;
      this._handleIceState(conn, state);
    });

    conn.on('data', (data) => {
      if (this.conn !== conn) return;

      const ctrl = parseSignalingControlPacket(data);
      if (ctrl === 'ping') {
        this.lastHeartbeatAt = Date.now();
        try {
          if (conn.open) conn.send(JSON.stringify({ type: 'pong' }));
        } catch {
          // Ignore reply errors.
        }
        return;
      }
      if (ctrl === 'pong') {
        this.lastHeartbeatAt = Date.now();
        if (this.reconnecting) {
          this._clearIceGraceTimer();
          this.reconnecting = false;
          this._emit('onReconnected');
        }
        return;
      }
      if (ctrl === 'bye') {
        this._clearConnectTimer();
        this._clearHeartbeat();
        this._clearIceGraceTimer();
        this._detachIceListener();
        this._emit('onClose', 'The other peer left the room.');
        return;
      }

      this._emit('onData', data);
    });

    conn.on('close', () => {
      if (this.conn !== conn) return;
      this._clearConnectTimer();
      this._clearHeartbeat();
      this._clearIceGraceTimer();
      this._detachIceListener();
      this._emit('onClose', 'The other peer disconnected or closed their tab.');
    });

    conn.on('error', () => {
      if (this.conn !== conn) return;
      this._clearConnectTimer();
      this._clearHeartbeat();
      this._clearIceGraceTimer();
      this._detachIceListener();
      this._emit('onError', 'Peer connection error. Tap "Reconnect to Room" to try again.');
    });

    return true;
  }

  /**
   * Sends an explicit graceful disconnect signal before tearing down the socket.
   */
  sendBye() {
    if (!this.conn || !this.conn.open) return;
    try {
      this.conn.send(JSON.stringify({ type: 'bye' }));
    } catch {
      // Ignore send errors during teardown.
    }
  }

  /**
   * Host: registers roomCode on the broker and waits for a peer to connect.
   */
  host(roomCode) {
    this.destroy();
    this.destroyed = false;
    this._ensurePeerLib();

    const fullId = `${PEER_ID_PREFIX}${roomCode}`;
    const peer = new window.Peer(fullId, { config: ICE_CONFIG });
    this.peer = peer;

    this._attachPeerReconnect(peer);

    peer.on('open', () => {
      if (this.peer !== peer) return;
      this._emit('onReady', roomCode);
    });

    peer.on('connection', (conn) => {
      if (this.peer !== peer) return;
      if (this.conn && this.conn !== conn) {
        try {
          conn.close();
        } catch {
          // Ignore close errors.
        }
        return;
      }
      this._attachConnection(conn);
    });

    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      this._clearConnectTimer();
      const type = err?.type || '';
      if (type === 'unavailable-id') {
        this._emit('onIdTaken');
      } else if (type === 'network' || type === 'server-error' || type === 'socket-error') {
        if (this.conn && this.conn.open) return;
        this._emit(
          'onError',
          'Could not reach the signaling broker. Check your connection and try again.',
        );
      } else if (!this.conn || !this.conn.open) {
        this._emit('onError', 'Signaling error occurred while hosting the room.');
      }
    });
  }

  /**
   * Joiner: connects directly to the host's registered roomCode.
   */
  join(roomCode) {
    this.destroy();
    this.destroyed = false;
    this._ensurePeerLib();

    const peer = new window.Peer(undefined, { config: ICE_CONFIG });
    this.peer = peer;

    this._attachPeerReconnect(peer);

    peer.on('open', () => {
      if (this.peer !== peer) return;
      const targetId = `${PEER_ID_PREFIX}${roomCode}`;
      const conn = peer.connect(targetId, { reliable: true, serialization: 'raw' });
      this._attachConnection(conn);
    });

    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      this._clearConnectTimer();
      const type = err?.type || '';
      if (type === 'peer-unavailable') {
        this._emit('onError', 'Code not found or host already left. Double-check the code.');
      } else if (type === 'network' || type === 'server-error' || type === 'socket-error') {
        if (this.conn && this.conn.open) return;
        this._emit(
          'onError',
          'Could not reach the signaling broker. Check your connection and try again.',
        );
      } else if (!this.conn || !this.conn.open) {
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
    this.reconnecting = false;
    this._clearConnectTimer();
    this._clearHeartbeat();
    this._clearIceGraceTimer();
    this._detachIceListener();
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
