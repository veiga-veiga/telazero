'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { PresenceEngine } = require('../server/PresenceEngine');
const { MSG, STREAM_MODE } = require('../server/protocol');

function createMockSocket() {
  const messages = [];
  return {
    messages,
    sendJson(obj) {
      messages.push(JSON.parse(JSON.stringify(obj)));
    },
    lastOfType(type) {
      for (let i = messages.length - 1; i >= 0; i--) {
        if (messages[i].type === type) return messages[i];
      }
      return null;
    },
    clear() {
      messages.length = 0;
    }
  };
}

test('Cadastro sem login e amizade mútua por código curto (#XXXX)', () => {
  const engine = new PresenceEngine();
  const sockRafael = createMockSocket();
  const sockLucas = createMockSocket();

  engine.registerMain(sockRafael, { userId: 'u_rafael', displayName: 'Rafael_PC', friendCode: 'RF84' });
  engine.registerMain(sockLucas, { userId: 'u_lucas', displayName: 'Lucas_GG', friendCode: 'LC99' });

  const regR = sockRafael.lastOfType(MSG.REGISTERED);
  assert.equal(regR.friendCode, 'RF84');
  assert.ok(regR.sessionToken.length >= 32);

  engine.addFriendByCode(sockRafael, { friendCode: '#LC99' });

  const addedForRafael = sockRafael.lastOfType(MSG.FRIEND_ADDED);
  const addedForLucas = sockLucas.lastOfType(MSG.FRIEND_ADDED);
  assert.equal(addedForRafael.friend.userId, 'u_lucas');
  assert.equal(addedForRafael.friend.status, 'online');
  assert.equal(addedForLucas.friend.userId, 'u_rafael');
  assert.equal(addedForLucas.friend.status, 'online');
});

test('Modo Privado invisível: apenas os 3 amigos marcados veem a live; os outros 3 veem apenas Online e são bloqueados na ACL WebRTC', () => {
  const engine = new PresenceEngine();
  const users = [
    { id: 'u_rafael', name: 'Rafael_PC', code: 'RF84', sock: createMockSocket() },
    { id: 'u_lucas', name: 'Lucas_GG', code: 'LC01', sock: createMockSocket() },
    { id: 'u_mariana', name: 'Mariana_Dev', code: 'MR02', sock: createMockSocket() },
    { id: 'u_pedro', name: 'Pedro_BR', code: 'PD03', sock: createMockSocket() },
    { id: 'u_ana', name: 'Ana_C', code: 'AN04', sock: createMockSocket() },
    { id: 'u_thiago', name: 'Thiago99', code: 'TH05', sock: createMockSocket() },
    { id: 'u_bruno', name: 'Bruno_K', code: 'BR06', sock: createMockSocket() }
  ];

  for (const u of users) {
    engine.registerMain(u.sock, { userId: u.id, displayName: u.name, friendCode: u.code });
  }
  for (let i = 1; i < users.length; i++) {
    engine.addFriendByCode(users[0].sock, { friendCode: users[i].code });
  }
  for (const u of users) u.sock.clear();

  engine.startStream(users[0].sock, {
    mode: STREAM_MODE.PRIVATE,
    allowedIds: ['u_lucas', 'u_mariana', 'u_pedro'],
    sourceLabel: 'Tela 1 (Principal)',
    quality: '1080p60',
    hasSystemAudio: true,
    hasMic: false,
    micLocked: true
  });

  const ack = users[0].sock.lastOfType(MSG.STREAM_STARTED_ACK);
  assert.ok(ack.stream.streamId.startsWith('str_'));
  assert.equal(ack.stream.mode, STREAM_MODE.PRIVATE);
  assert.deepEqual(ack.stream.allowedIds.sort(), ['u_lucas', 'u_mariana', 'u_pedro']);

  for (const idx of [1, 2, 3]) {
    const evt = users[idx].sock.lastOfType(MSG.FRIEND_STATUS_CHANGED);
    assert.equal(evt.friend.status, 'live');
    assert.equal(evt.friend.stream.mode, STREAM_MODE.PRIVATE);
    assert.equal(evt.friend.stream.quality, '1080p60');
  }

  for (const idx of [4, 5, 6]) {
    const evt = users[idx].sock.lastOfType(MSG.FRIEND_STATUS_CHANGED);
    assert.equal(evt.friend.status, 'online');
    assert.equal(evt.friend.stream, null);
  }

  users[0].sock.clear();
  engine.handleWatchRequest(users[4].sock, { broadcasterId: 'u_rafael', streamId: ack.stream.streamId });
  assert.equal(users[4].sock.lastOfType(MSG.WATCH_DENIED).reason, 'UNAUTHORIZED');
  assert.equal(users[0].sock.lastOfType(MSG.WATCH_REQUEST), null);
});

test('Alteração de permissões ao vivo: revogar amigo expulsa sessão e oculta live sem derrubar demais espectadores', () => {
  const engine = new PresenceEngine();
  const sRafael = createMockSocket();
  const sLucas = createMockSocket();
  const sPedro = createMockSocket();
  const sAna = createMockSocket();

  engine.registerMain(sRafael, { userId: 'u_rafael', displayName: 'Rafael_PC', friendCode: 'RF84' });
  engine.registerMain(sLucas, { userId: 'u_lucas', displayName: 'Lucas_GG', friendCode: 'LC01' });
  engine.registerMain(sPedro, { userId: 'u_pedro', displayName: 'Pedro_BR', friendCode: 'PD03' });
  engine.registerMain(sAna, { userId: 'u_ana', displayName: 'Ana_C', friendCode: 'AN04' });

  engine.addFriendByCode(sRafael, { friendCode: 'LC01' });
  engine.addFriendByCode(sRafael, { friendCode: 'PD03' });
  engine.addFriendByCode(sRafael, { friendCode: 'AN04' });

  engine.startStream(sRafael, { mode: STREAM_MODE.PRIVATE, allowedIds: ['u_lucas', 'u_pedro'], sourceLabel: 'Jogo' });
  const streamId = sRafael.lastOfType(MSG.STREAM_STARTED_ACK).stream.streamId;

  engine.handleWatchRequest(sLucas, { broadcasterId: 'u_rafael', streamId, slot: 'a' });
  engine.handleWatchRequest(sPedro, { broadcasterId: 'u_rafael', streamId, slot: 'a' });

  sLucas.clear();
  sPedro.clear();
  sAna.clear();

  engine.updateStreamAccess(sRafael, { mode: STREAM_MODE.PRIVATE, allowedIds: ['u_lucas', 'u_ana'] });

  assert.equal(sPedro.lastOfType(MSG.WATCH_DENIED).reason, 'ACCESS_REVOKED');
  assert.equal(sPedro.lastOfType(MSG.FRIEND_STATUS_CHANGED).friend.status, 'online');
  assert.equal(sAna.lastOfType(MSG.FRIEND_STATUS_CHANGED).friend.status, 'live');
  assert.equal(sLucas.lastOfType(MSG.WATCH_DENIED), null);
});

test('Hot-Swap Make-Before-Break: permite slots paralelos (a e b) para o mesmo espectador sem duplicar contagem e fecha apenas o slot antigo', () => {
  const engine = new PresenceEngine();
  const sRafael = createMockSocket();
  const sAna = createMockSocket();

  engine.registerMain(sRafael, { userId: 'u_rafael', displayName: 'Rafael_PC', friendCode: 'RF84' });
  engine.registerMain(sAna, { userId: 'u_ana', displayName: 'Ana_C', friendCode: 'AN04' });
  engine.addFriendByCode(sRafael, { friendCode: 'AN04' });

  engine.startStream(sRafael, { mode: STREAM_MODE.PRIVATE, allowedIds: ['u_ana'], sourceLabel: 'Tela 1' });
  const streamId = sRafael.lastOfType(MSG.STREAM_STARTED_ACK).stream.streamId;

  // Ana abre conexão inicial no slot 'a'
  engine.handleWatchRequest(sAna, { broadcasterId: 'u_rafael', streamId, slot: 'a' });
  assert.equal(sRafael.lastOfType(MSG.WATCH_REQUEST).viewerKey, 'u_ana:main:a');

  // Ana inicia Hot-Swap paralelo no slot 'b' enquanto 'a' ainda toca
  engine.handleWatchRequest(sAna, { broadcasterId: 'u_rafael', streamId, slot: 'b' });
  assert.equal(sRafael.lastOfType(MSG.WATCH_REQUEST).viewerKey, 'u_ana:main:b');

  // Contagem única de espectadores continua sendo 1 (não duplica)
  const viewersSummary = sRafael.lastOfType(MSG.VIEWERS_UPDATED).stream.viewers;
  assert.equal(viewersSummary.length, 1);

  // Troca concluída: Ana encerra apenas o slot 'a'
  sRafael.clear();
  engine.handleWatchStop(sAna, { broadcasterId: 'u_rafael', slot: 'a' });
  assert.equal(sRafael.lastOfType(MSG.WATCH_STOP).viewerKey, 'u_ana:main:a');
  assert.equal(sRafael.lastOfType(MSG.VIEWERS_UPDATED).stream.viewers.length, 1);
});

test('Janela Pop-out exige sessionToken válido e respeita ACL do Modo Privado', () => {
  const engine = new PresenceEngine();
  const sRafael = createMockSocket();
  const sLucas = createMockSocket();
  const sPopoutValid = createMockSocket();
  const sPopoutFake = createMockSocket();

  engine.registerMain(sRafael, { userId: 'u_rafael', displayName: 'Rafael_PC', friendCode: 'RF84' });
  engine.registerMain(sLucas, { userId: 'u_lucas', displayName: 'Lucas_GG', friendCode: 'LC01' });
  const lucasToken = sLucas.lastOfType(MSG.REGISTERED).sessionToken;

  engine.addFriendByCode(sRafael, { friendCode: 'LC01' });
  engine.startStream(sRafael, { mode: STREAM_MODE.PRIVATE, allowedIds: ['u_lucas'], sourceLabel: 'Tela 1' });
  const streamId = sRafael.lastOfType(MSG.STREAM_STARTED_ACK).stream.streamId;

  engine.registerPopout(sPopoutFake, { userId: 'u_lucas', sessionToken: 'token-invalido', popoutId: 'p1' });
  assert.equal(sPopoutFake.lastOfType(MSG.ERROR).code, 'UNAUTHORIZED_POPOUT');

  engine.registerPopout(sPopoutValid, { userId: 'u_lucas', sessionToken: lucasToken, popoutId: 'p2' });
  assert.equal(sPopoutValid.lastOfType(MSG.POPOUT_REGISTERED).popoutId, 'p2');

  sRafael.clear();
  engine.handleWatchRequest(sPopoutValid, { broadcasterId: 'u_rafael', streamId, slot: 'a' });
  assert.equal(sRafael.lastOfType(MSG.WATCH_REQUEST).viewerKey, 'u_lucas:popout:p2:a');
});

test('Telemetria ao vivo (stream_telemetry) é entregue apenas a espectadores ativos autorizados na ACL', () => {
  const engine = new PresenceEngine();
  const host = createMockSocket();
  const allowedViewer = createMockSocket();
  const blockedFriend = createMockSocket();

  engine.registerMain(host, { userId: 'u_host', displayName: 'Host' });
  engine.registerMain(allowedViewer, { userId: 'u_ok', displayName: 'OkViewer' });
  engine.registerMain(blockedFriend, { userId: 'u_no', displayName: 'BlockedFriend' });

  const hostCode = host.lastOfType(MSG.REGISTERED).friendCode;
  engine.addFriendByCode(allowedViewer, { friendCode: hostCode });
  engine.addFriendByCode(blockedFriend, { friendCode: hostCode });

  engine.startStream(host, { mode: STREAM_MODE.PRIVATE, allowedIds: ['u_ok'], sourceLabel: 'Tela 1', quality: '1080p60' });
  const streamId = host.lastOfType(MSG.STREAM_STARTED_ACK).stream.streamId;

  engine.handleWatchRequest(allowedViewer, { broadcasterId: 'u_host', streamId, slot: 'a' });
  allowedViewer.clear();
  blockedFriend.clear();

  engine.relayStreamTelemetry(host, {
    streamId,
    capturedFps: 60,
    sentFps: 60,
    encoderImplementation: 'ExternalEncoder',
    powerEfficientEncoder: true
  });

  const tel = allowedViewer.lastOfType(MSG.STREAM_TELEMETRY);
  assert.ok(tel);
  assert.equal(tel.capturedFps, 60);
  assert.equal(tel.sentFps, 60);
  assert.equal(tel.powerEfficientEncoder, true);
  assert.equal(blockedFriend.lastOfType(MSG.STREAM_TELEMETRY), null);
});
