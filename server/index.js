'use strict';

const http = require('http');
const { WebSocketServer } = require('ws');
const { PresenceEngine } = require('./PresenceEngine');
const { MSG, safeJsonParse } = require('./protocol');

const PORT = Number(process.env.TELAZERO_PORT || process.env.PORT || 8787);
const HOST = process.env.TELAZERO_HOST || '0.0.0.0';

function createSignalingServer(options = {}) {
  const port = options.port ?? PORT;
  const host = options.host ?? HOST;
  const engine = new PresenceEngine();

  const httpServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        status: 'ok',
        service: 'telazero-signaling',
        onlineUsers: Array.from(engine.users.values()).filter((u) => u.online).length
      }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('TelaZero Signaling & Presence Server ativo.\n');
  });

  const wss = new WebSocketServer({ server: httpServer });

  wss.on('connection', (ws) => {
    ws.isAlive = true;
    ws.sendJson = (obj) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(obj));
      }
    };

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (raw) => {
      const msg = safeJsonParse(raw.toString('utf8'));
      if (!msg || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case MSG.PING:
          ws.sendJson({ type: MSG.PONG, ts: Date.now() });
          break;
        case MSG.REGISTER:
          engine.registerMain(ws, msg);
          break;
        case MSG.REGISTER_POPOUT:
          engine.registerPopout(ws, msg);
          break;
        case MSG.UPDATE_PROFILE:
          engine.updateProfile(ws, msg);
          break;
        case MSG.ADD_FRIEND_BY_CODE:
          engine.addFriendByCode(ws, msg);
          break;
        case MSG.REMOVE_FRIEND:
          engine.removeFriend(ws, msg);
          break;
        case MSG.START_STREAM:
          engine.startStream(ws, msg);
          break;
        case MSG.UPDATE_STREAM_ACCESS:
          engine.updateStreamAccess(ws, msg);
          break;
        case MSG.STOP_STREAM:
          engine.stopStream(ws);
          break;
        case MSG.WATCH_REQUEST:
          engine.handleWatchRequest(ws, msg);
          break;
        case MSG.WATCH_STOP:
          engine.handleWatchStop(ws, msg);
          break;
        case MSG.STREAM_TELEMETRY:
          engine.relayStreamTelemetry(ws, msg);
          break;
        case MSG.RTC_OFFER:
        case MSG.RTC_ANSWER:
        case MSG.RTC_ICE:
          engine.relayRtcSignal(ws, msg);
          break;
        default:
          ws.sendJson({ type: MSG.ERROR, code: 'UNKNOWN_TYPE', message: `Tipo não suportado: ${msg.type}` });
      }
    });

    ws.on('close', () => {
      engine.handleDisconnect(ws);
    });

    ws.on('error', () => {
      engine.handleDisconnect(ws);
    });
  });

  // Heartbeat para limpar conexões zumbis
  const interval = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) {
        engine.handleDisconnect(ws);
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 25000);

  wss.on('close', () => clearInterval(interval));

  let isRunning = false;

  return {
    engine,
    httpServer,
    wss,
    getStatus: () => ({
      running: isRunning,
      host,
      port,
      onlineUsers: Array.from(engine.users.values()).filter((u) => u.online).length
    }),
    start: () => new Promise((resolve, reject) => {
      const onError = (err) => {
        isRunning = false;
        reject(err);
      };
      httpServer.once('error', onError);
      httpServer.listen(port, host, () => {
        httpServer.removeListener('error', onError);
        isRunning = true;
        console.log(`[TelaZero Server] WebSocket ativo em ws://${host}:${port} (saúde: http://localhost:${port}/health)`);
        resolve({ host, port });
      });
    }),
    stop: () => new Promise((resolve) => {
      clearInterval(interval);
      isRunning = false;
      for (const ws of wss.clients) {
        try { ws.terminate(); } catch { /* ignore */ }
      }
      wss.close(() => {
        try {
          httpServer.close(() => resolve());
        } catch {
          resolve();
        }
      });
    })
  };
}

if (require.main === module) {
  const srv = createSignalingServer();
  srv.start();
}

module.exports = { createSignalingServer };
