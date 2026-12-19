/**
 * Cliente WebSocket do telazero com reconexão automática, heartbeat e despacho de eventos.
 */
export class SignalingClient extends EventTarget {
  constructor() {
    super();
    this.ws = null;
    this.serverUrl = 'wss://telazero-server.caslu-apps.workers.dev';
    this.connected = false;
    this.reconnectTimer = null;
    this.pingTimer = null;
    this.registerPayload = null;
    this.mode = 'main'; // 'main' | 'popout'
    this.sessionToken = null;
    this.intentionalClose = false;
  }

  connectMain(serverUrl, registerPayload) {
    this.serverUrl = serverUrl || 'wss://telazero-server.caslu-apps.workers.dev';
    this.registerPayload = registerPayload;
    this.mode = 'main';
    this.intentionalClose = false;
    this._openSocket();
  }

  connectPopout(serverUrl, { userId, sessionToken, popoutId }) {
    this.serverUrl = serverUrl || 'wss://telazero-server.caslu-apps.workers.dev';
    this.registerPayload = { userId, sessionToken, popoutId };
    this.mode = 'popout';
    this.intentionalClose = false;
    this._openSocket();
  }

  _openSocket() {
    this._detachSocket();
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);

    try {
      this.ws = new WebSocket(this.serverUrl);
    } catch (err) {
      this._emit('connection', { connected: false, error: err.message });
      this._scheduleReconnect();
      return;
    }

    const socket = this.ws;
    socket.onopen = () => {
      if (this.ws !== socket) return;
      this.connected = true;
      this._emit('connection', { connected: true });

      if (this.mode === 'popout') {
        this.send({ type: 'register_popout', ...this.registerPayload });
      } else {
        this.send({ type: 'register', ...this.registerPayload });
      }

      this.pingTimer = setInterval(() => {
        if (this.connected) this.send({ type: 'ping' });
      }, 15000);
    };

    socket.onmessage = (event) => {
      if (this.ws !== socket) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'registered' && msg.sessionToken) {
        this.sessionToken = msg.sessionToken;
      }
      this._emit(msg.type, msg);
    };

    socket.onclose = () => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.connected = false;
      clearInterval(this.pingTimer);
      this._emit('connection', { connected: false });
      if (!this.intentionalClose) {
        this._scheduleReconnect();
      }
    };

    socket.onerror = () => {
      if (this.ws !== socket) return;
      this._emit('connection', { connected: false, error: 'Falha ao conectar ao servidor de presença.' });
    };
  }

  _scheduleReconnect() {
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => {
      if (!this.intentionalClose) this._openSocket();
    }, 3000);
  }

  send(payload) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(payload));
      return true;
    }
    return false;
  }

  disconnect() {
    this.intentionalClose = true;
    clearTimeout(this.reconnectTimer);
    clearInterval(this.pingTimer);
    this._detachSocket();
  }

  _detachSocket() {
    const old = this.ws;
    this.ws = null;
    this.connected = false;
    if (old) {
      old.onopen = old.onmessage = old.onclose = old.onerror = null;
      try { old.close(); } catch { /* já fechado */ }
    }
  }

  _emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }
}
