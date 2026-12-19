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
    constructor() {
      this.tracks = [];
    }
    addTrack(t) {
      this.tracks.push(t);
    }
    getTracks() {
      return this.tracks;
    }
  }

  class MockRTCPeerConnection extends EventTarget {
    constructor() {
      super();
      this.remoteDescription = null;
      this.localDescription = null;
      this.connectionState = 'new';
      this.addedCandidates = [];
    }
    async setRemoteDescription(desc) {
      this.remoteDescription = desc;
    }
    async setLocalDescription(desc) {
      this.localDescription = desc;
    }
    async addIceCandidate(candidate) {
      if (!this.remoteDescription) {
        throw new Error('remoteDescription is null');
      }
      this.addedCandidates.push(candidate);
    }
    async createAnswer() {
      return { type: 'answer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' };
    }
    getTransceivers() {
      return [];
    }
    close() {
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

  return () => {
    globalThis.RTCPeerConnection = prev.RTCPeerConnection;
    globalThis.RTCSessionDescription = prev.RTCSessionDescription;
    globalThis.RTCIceCandidate = prev.RTCIceCandidate;
    globalThis.RTCRtpReceiver = prev.RTCRtpReceiver;
    globalThis.MediaStream = prev.MediaStream;
    globalThis.document = prev.document;
  };
}

test('ICE candidates que chegam antes de setRemoteDescription são enfileirados e drenados sem descarte', async () => {
  const restore = setupWebRTCGlobals();
  const signaling = createMockSignaling();
  const events = [];
  const diagnostics = {
    recordEvent: (level, code, data) => events.push({ level, code, data })
  };
  const mgr = new WebRTCManager(signaling, diagnostics);
  try {

    // 1. Fluxo Outbound: candidato chega antes do peer existir e antes de rtc_answer
    const viewerKey = 'viewer-1';
    const c1 = { candidate: 'candidate:1 1 udp 2122260223 192.168.0.10 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 };
    const c2 = { candidate: 'candidate:2 1 udp 2122260223 192.168.0.11 5001 typ host', sdpMid: '0', sdpMLineIndex: 0 };

    signaling.emit('rtc_ice', { viewerKey, candidate: c1 });
    const pcOut = new globalThis.RTCPeerConnection();
    mgr.outboundPeers.set(viewerKey, pcOut);
    signaling.emit('rtc_ice', { viewerKey, candidate: c2 });

    assert.equal(pcOut.addedCandidates.length, 0, 'Não deve aplicar ICE antes de remoteDescription');
    assert.equal(mgr.pendingOutboundIce.get(viewerKey).length, 2, 'Deve manter os 2 candidatos na fila');

    signaling.emit('rtc_answer', {
      viewerKey,
      sdp: { type: 'answer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' }
    });

    await new Promise((r) => setTimeout(r, 20));
    assert.equal(pcOut.addedCandidates.length, 2, 'Todos os candidatos outbound devem ser aplicados após setRemoteDescription');
    assert.equal(mgr.pendingOutboundIce.has(viewerKey), false, 'Fila outbound deve ser limpa após drenagem');

    // 2. Fluxo Inbound: candidato chega antes de rtc_offer criar o slot
    mgr.watchingBroadcasterId = 'host-1';
    const cIn = { candidate: 'candidate:3 1 udp 2122260223 10.0.0.5 6000 typ host', sdpMid: '0', sdpMLineIndex: 0 };
    signaling.emit('rtc_ice', { fromUserId: 'host-1', slot: 'a', candidate: cIn });

    assert.equal(mgr.pendingInboundIce.get('a').length, 1, 'Deve enfileirar candidato inbound antes da offer');

    signaling.emit('rtc_offer', {
      fromUserId: 'host-1',
      streamId: 'stream-1',
      slot: 'a',
      sdp: { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' }
    });

    await new Promise((r) => setTimeout(r, 20));
    const slotEntry = mgr.inboundSlots.get('a');
    assert.ok(slotEntry, 'Slot a deve existir após rtc_offer');
    assert.equal(slotEntry.pc.addedCandidates.length, 1, 'Candidato inbound deve ser aplicado após setRemoteDescription');
    assert.equal(mgr.pendingInboundIce.has('a'), false, 'Fila inbound deve ser limpa após drenagem');
    assert.ok(events.some((e) => e.code === 'ICE_CANDIDATE_QUEUED'), 'Deve registrar evento ICE_CANDIDATE_QUEUED');

  } finally {
    mgr.stopWatching(false);
    mgr._closeOutboundPeer('viewer-1');
    restore();
  }
});

test('HotSwap aborta e não promove slot standby quando não há frame de vídeo dentro do timeout', async () => {
  const restore = setupWebRTCGlobals();
  try {
    const signaling = createMockSignaling();
    const events = [];
    const hotswapFailures = [];
    const diagnostics = {
      recordEvent: (level, code, data) => events.push({ level, code, data }),
      recordHotSwapFailure: (reason, errorMsg) => hotswapFailures.push({ reason, errorMsg }),
      recordHotSwapSuccess: () => {
        throw new Error('Não deveria chamar recordHotSwapSuccess sem frame de vídeo');
      }
    };
    const mgr = new WebRTCManager(signaling, diagnostics);

    mgr.watchingBroadcasterId = 'host-1';
    mgr.watchingStreamId = 'stream-1';
    mgr.activeSlot = 'a';
    mgr.standbySlot = 'b';
    mgr.hotSwapInProgress = true;
    mgr.hotSwapReason = 'ICE_FAILED';

    let completed = false;
    mgr._completeHotSwap = () => {
      completed = true;
    };

    const pcStandby = new globalThis.RTCPeerConnection();
    mgr.inboundSlots.set('b', { pc: pcStandby, stream: new globalThis.MediaStream() });

    await assert.rejects(
      () => mgr._waitForReadyVideoFrame(new globalThis.MediaStream(), pcStandby, 50),
      /HOTSWAP_ABORTED_NO_FRAME/
    );

    mgr._abortHotSwap('HOTSWAP_ABORTED_NO_FRAME');

    assert.equal(completed, false, 'HotSwap não pode promover slot standby sem frame');
    assert.equal(mgr.hotSwapInProgress, false, 'hotSwapInProgress deve voltar para false');
    assert.equal(mgr.activeSlot, 'a', 'Slot ativo deve permanecer no slot a');
    assert.ok(events.some((e) => e.code === 'HOTSWAP_ABORTED_NO_FRAME'), 'Deve registrar HOTSWAP_ABORTED_NO_FRAME');
    assert.equal(hotswapFailures.length, 1, 'Deve registrar falha do HotSwap');

    mgr.stopWatching(false);
  } finally {
    restore();
  }
});

test('C01/C02: relay real com viewerKey nos dois sentidos e criação real da oferta', async t => {
  const { PresenceEngine } = await import('../server/PresenceEngine.js');
  const restore = setupWebRTCGlobals();
  t.after(restore);
  globalThis.RTCPeerConnection.prototype.createOffer = async () => ({
    type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n'
  });
  const engine = new PresenceEngine();
  const socket = () => ({ messages: [], sendJson(msg) { this.messages.push(msg); } });
  const host = socket(), viewer = socket();
  engine.registerMain(host, { userId: 'u_host', displayName: 'Host', friendCode: 'HF84' });
  engine.registerMain(viewer, { userId: 'u_viewer', displayName: 'Viewer', friendCode: 'LC99' });
  engine.addFriendByCode(host, { friendCode: 'LC99' });
  engine.startStream(host, { mode: 'private', allowedIds: ['u_viewer'], quality: '1080p60' });
  const streamId = engine.users.get('u_host').activeStream.streamId;
  engine.handleWatchRequest(viewer, { broadcasterId: 'u_host', streamId, slot: 'a' });
  const viewerKey = host.messages.find(m => m.type === 'watch_request').viewerKey;
  engine.relayRtcSignal(host, { type: 'rtc_ice', streamId, targetViewerKey: viewerKey, candidate: { candidate: 'host' } });
  engine.relayRtcSignal(viewer, { type: 'rtc_ice', streamId, targetUserId: 'u_host', slot: 'a', candidate: { candidate: 'viewer' } });
  const hs = createMockSignaling(), vs = createMockSignaling();
  const tx = new WebRTCManager(hs), rx = new WebRTCManager(vs);
  try {
    tx.setActiveStreamId(streamId);
    tx.composedBroadcastStream = new MediaStream();
    rx.startWatching('u_host', streamId);
    // Transmissor e espectador também podem assistir um ao outro.
    tx.startWatching('u_viewer', 'other');
    for (const [sock, signal] of [[host, hs], [viewer, vs]]) {
      const msg = sock.messages.find(m => m.type === 'rtc_ice');
      assert.equal(msg.viewerKey, viewerKey);
      signal.emit('rtc_ice', msg);
    }
    assert.equal(rx.pendingOutboundIce.size, 0);
    assert.equal(rx.pendingInboundIce.get('a').length, 1);
    assert.equal(tx.pendingOutboundIce.get(viewerKey).length, 1);
    await tx._createOutboundOffer(viewerKey, streamId);
    const offer = hs.sent.find(m => m.type === 'rtc_offer');
    await rx._handleIncomingOffer('u_host', streamId, offer.sdp, 'a');
    hs.emit('rtc_answer', { viewerKey, streamId, sdp: vs.sent.find(m => m.type === 'rtc_answer').sdp });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(tx.outboundPeers.get(viewerKey).addedCandidates[0].candidate, 'viewer');
    assert.equal(rx.inboundSlots.get('a').pc.addedCandidates[0].candidate, 'host');
    assert.equal(tx.pendingOutboundIce.size + rx.pendingInboundIce.size, 0);
    vs.emit('rtc_ice', { ...viewer.messages.find(m => m.type === 'rtc_ice'), streamId: 'obsolete' });
    assert.equal(rx.inboundSlots.get('a').pc.addedCandidates.length, 1);
  } finally {
    tx._closeOutboundPeer(viewerKey);
    rx.stopWatching(false);
    tx.stopWatching(false);
  }
});

test('C03: os 350 ms de aposentadoria do slot não atingem a nova sessão', async () => {
  const signaling = createMockSignaling();
  const rtc = new WebRTCManager(signaling);
  rtc.startWatching('host1', 's1');
  rtc.inboundSlots.set('a', { pc: { close() {} } });
  rtc.triggerSeamlessHotSwap();
  rtc._completeHotSwap('b', {});
  rtc.startWatching('host2', 's2');
  let closed = false;
  const peer = { close() { closed = true; } };
  rtc.inboundSlots.set('a', { pc: peer });
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(closed, false);
  assert.equal(rtc.inboundSlots.get('a').pc, peer);
  assert.ok(!signaling.sent.some(m => m.type === 'watch_stop' && m.broadcasterId === 'host2'));
  rtc.stopWatching(false);
});

test('I10: sonda de vídeo antiga é cancelada quando o peer é substituído', async t => {
  t.after(setupWebRTCGlobals());
  const rtc = new WebRTCManager(createMockSignaling());
  rtc.startWatching('host', 'one');
  rtc.triggerSeamlessHotSwap();
  const offer = { type: 'offer', sdp: 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\n' };
  try {
    await rtc._handleIncomingOffer('host', 'one', offer, 'b');
    const old = rtc.inboundSlots.get('b');
    old.pc.ontrack({ track: { kind: 'video' }, streams: [old.stream] });
    await rtc._handleIncomingOffer('host', 'one', offer, 'b');
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(old.probeController.signal.aborted);
    assert.equal(rtc.hotSwapInProgress, true);
    assert.equal(rtc.activeSlot, 'a');
    assert.notEqual(rtc.inboundSlots.get('b').pc, old.pc);
  } finally { rtc.stopWatching(false); }
});

test('I11: callbacks antigos não encerram o socket atual', async t => {
  const { SignalingClient } = await import('../renderer/js/signalingClient.js');
  const original = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = original; });
  globalThis.WebSocket = class {
    static OPEN = 1;
    readyState = 1;
    sent = [];
    send(data) { this.sent.push(JSON.parse(data)); }
    close() { this.readyState = 3; }
  };
  const client = new SignalingClient();
  client.connectMain('ws://localhost', {});
  const { onclose, onmessage } = client.ws;
  client.connectMain('ws://localhost', {});
  try {
    client.ws.onopen();
    assert.equal(client.ws.sent[0].type, 'register');
    onclose();
    onmessage({ data: JSON.stringify({ type: 'registered', sessionToken: 'obsolete' }) });
    assert.equal(client.connected, true);
    assert.equal(client.sessionToken, null);
    assert.equal(client.reconnectTimer, null);
  } finally { client.disconnect(); }
});
