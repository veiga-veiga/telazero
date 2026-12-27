import test from 'node:test';
import assert from 'node:assert/strict';
import { WebRTCManager } from '../renderer/js/webrtcManager.js';

function createMockSignaling() {
  const target = new EventTarget();
  target.sent = [];
  target.send = (msg) => target.sent.push(msg);
  target.emit = (type, detail) => target.dispatchEvent(new CustomEvent(type, { detail }));
  return target;
}

function setupWebRTCGlobals() {
  const prev = {
    RTCPeerConnection: globalThis.RTCPeerConnection,
    RTCSessionDescription: globalThis.RTCSessionDescription,
    RTCIceCandidate: globalThis.RTCIceCandidate,
    RTCRtpReceiver: globalThis.RTCRtpReceiver,
    MediaStream: globalThis.MediaStream,
    document: globalThis.document
  };

  const createdConfigs = [];

  class MockRTCSessionDescription {
    constructor(init) {
      this.type = init.type;
      this.sdp = init.sdp;
    }
  }

  class MockRTCIceCandidate {
    constructor(init) {
      Object.assign(this, init);
    }
  }

  class MockMediaStream {
    constructor(tracks = []) {
      this.tracks = tracks;
    }
    addTrack(t) {
      this.tracks.push(t);
    }
    getTracks() {
      return this.tracks;
    }
  }

  class MockRTCPeerConnection extends EventTarget {
    constructor(config = {}) {
      super();
      createdConfigs.push(config);
      this.config = config;
      this.remoteDescription = null;
      this.localDescription = null;
      this.connectionState = 'new';
      this.iceConnectionState = 'new';
      this.addedCandidates = [];
      this.closed = false;
    }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
    }
    async setLocalDescription(desc) {
      this.localDescription = desc;
    }
    async addIceCandidate(candidate) {
      if (!this.remoteDescription) throw new Error('remoteDescription is null');
      this.addedCandidates.push(candidate);
    }
    async createAnswer() {
      return { type: 'answer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' };
    }
    async createOffer() {
      return { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' };
    }
    getTransceivers() {
      return [];
    }
    close() {
      this.closed = true;
      this.connectionState = 'closed';
    }
  }

  globalThis.RTCPeerConnection = MockRTCPeerConnection;
  globalThis.RTCSessionDescription = MockRTCSessionDescription;
  globalThis.RTCIceCandidate = MockRTCIceCandidate;
  globalThis.RTCRtpReceiver = {};
  globalThis.MediaStream = MockMediaStream;
  globalThis.document = {
    createElement: () => ({
      muted: false,
      playsInline: false,
      autoplay: false,
      srcObject: null,
      play: () => Promise.resolve()
    })
  };

  return {
    createdConfigs,
    restore: () => {
      globalThis.RTCPeerConnection = prev.RTCPeerConnection;
      globalThis.RTCSessionDescription = prev.RTCSessionDescription;
      globalThis.RTCIceCandidate = prev.RTCIceCandidate;
      globalThis.RTCRtpReceiver = prev.RTCRtpReceiver;
      globalThis.MediaStream = prev.MediaStream;
      globalThis.document = prev.document;
    }
  };
}

test('v1.3.3: Hot-Swap timeout padrão >= 12000ms e iceCandidatePoolSize: 4 com STUN Google+Cloudflare', async () => {
  const { createdConfigs, restore } = setupWebRTCGlobals();
  const signaling = createMockSignaling();
  const mgr = new WebRTCManager(signaling, { recordEvent() {} });
  try {
    assert.ok(mgr.hotSwapFrameTimeoutMs >= 12000, `expected >= 12000ms, got ${mgr.hotSwapFrameTimeoutMs}`);
    assert.equal(mgr.iceFailedTimeoutMs, 15000);
    assert.equal(mgr.iceFailedMaxRetries, 2);

    mgr.startWatching('host-1', 'stream-1');
    await mgr._handleIncomingOffer('host-1', 'stream-1', {
      type: 'offer',
      sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'
    }, 'a');

    assert.equal(createdConfigs.length, 1);
    assert.equal(createdConfigs[0].iceCandidatePoolSize, 4);
    const urls = (createdConfigs[0].iceServers || []).map((s) => s.urls).flat();
    assert.ok(urls.some((u) => u.includes('google.com')), 'deve incluir STUN do Google');
    assert.ok(urls.some((u) => u.includes('cloudflare.com')), 'deve incluir STUN da Cloudflare');
  } finally {
    mgr.stopWatching(false);
    restore();
  }
});

test('v1.3.3: ICE_FAILED fecha PC morta, tenta reconexao limpa e encerra ao esgotar retentativas', async () => {
  const { restore } = setupWebRTCGlobals();
  const signaling = createMockSignaling();
  const events = [];
  const mgr = new WebRTCManager(signaling, {
    recordEvent: (level, code, data) => events.push({ level, code, data })
  });
  mgr.iceFailedBackoffMs = [10, 20];
  mgr.iceFailedTimeoutMs = 30;

  let endedEvent = null;
  mgr.addEventListener('watch-ended', (e) => { endedEvent = e.detail; });

  try {
    mgr.startWatching('host-1', 'stream-1');
    await mgr._handleIncomingOffer('host-1', 'stream-1', {
      type: 'offer',
      sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'
    }, 'a');

    const deadPc = mgr.inboundSlots.get('a').pc;
    deadPc.connectionState = 'failed';
    mgr.triggerSeamlessHotSwap('ICE_FAILED');

    assert.equal(deadPc.closed, true, 'PC morta deve ser fechada imediatamente antes de reconectar');
    assert.equal(mgr.hotSwapInProgress, false, 'Não deve fazer Make-Before-Break paralelo com PC morta');
    assert.equal(mgr.inboundSlots.has('a'), false, 'Slot morto deve ser removido');

    await new Promise((r) => setTimeout(r, 150));

    assert.ok(endedEvent, 'Deve emitir watch-ended após esgotar retentativas');
    assert.equal(endedEvent.reason, 'ICE_FAILED');
    assert.ok(events.some((e) => e.code === 'ICE_FAILED_EXHAUSTED'));
    assert.equal(mgr.watchingBroadcasterId, null, 'Estado de assistindo deve ser encerrado de forma limpa');
  } finally {
    mgr.stopWatching(false);
    restore();
  }
});

test('v1.3.3: descarta pendingIceCandidates antigos ao recriar conexão para o mesmo peer', async () => {
  const { restore } = setupWebRTCGlobals();
  const signaling = createMockSignaling();
  const mgr = new WebRTCManager(signaling, { recordEvent() {} });
  const offer = { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' };

  try {
    // Inbound: sessão já existe no slot 'a', chega candidato atrasado e depois nova offer
    mgr.startWatching('host-1', 'stream-1');
    await mgr._handleIncomingOffer('host-1', 'stream-1', offer, 'a');
    const oldPc = mgr.inboundSlots.get('a').pc;
    mgr.pendingInboundIce.set('a', [{ candidate: 'stale-inbound', sdpMid: '0', sdpMLineIndex: 0 }]);

    await mgr._handleIncomingOffer('host-1', 'stream-1', offer, 'a');
    const newPc = mgr.inboundSlots.get('a').pc;

    assert.equal(oldPc.closed, true, 'PC antiga deve ser fechada');
    assert.notEqual(newPc, oldPc);
    assert.equal(newPc.addedCandidates.length, 0, 'Candidatos atrasados da sessão antiga não devem ser aplicados na nova PC');
    assert.equal(mgr.pendingInboundIce.has('a'), false, 'Fila pendingInboundIce antiga deve ser limpa');

    // Outbound: peer já existe para viewerKey, fila pendente deve ser descartada ao recriar oferta
    mgr.composedBroadcastStream = new globalThis.MediaStream();
    await mgr._createOutboundOffer('viewer-1', 'stream-1');
    const oldOutPc = mgr.outboundPeers.get('viewer-1');
    mgr.pendingOutboundIce.set('viewer-1', [{ candidate: 'stale-outbound', sdpMid: '0', sdpMLineIndex: 0 }]);

    await mgr._createOutboundOffer('viewer-1', 'stream-1');
    const newOutPc = mgr.outboundPeers.get('viewer-1');

    assert.equal(oldOutPc.closed, true, 'PC outbound antiga deve ser fechada');
    assert.notEqual(newOutPc, oldOutPc);
    assert.equal(mgr.pendingOutboundIce.has('viewer-1'), false, 'Fila pendingOutboundIce antiga deve ser limpa');
  } finally {
    mgr._closeOutboundPeer('viewer-1');
    mgr.stopWatching(false);
    restore();
  }
});
