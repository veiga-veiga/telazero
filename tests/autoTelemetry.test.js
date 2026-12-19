'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { IdentityStore } = require('../electron/identityStore');
const { AutoTelemetry, deriveReportsUrl, sanitizeReport } = require('../electron/autoTelemetry');

function setup(t, fetchImpl, now) {
  const userData = fs.mkdtempSync(path.join(__dirname, 'telemetry-'));
  t.after(() => fs.rmSync(userData, { recursive: true, force: true }));
  const store = new IdentityStore(userData);
  store.saveTelemetryChoice(true);
  const service = new AutoTelemetry({ userData, getProfile: () => store.getProfile(), fetchImpl, now });
  return { service, store, userData };
}

test('URL usa /reports na origem configurada, sem credenciais ou query', () => {
  assert.equal(deriveReportsUrl('wss://example.org/ws?token=abc#test'), 'https://example.org/reports');
  assert.equal(deriveReportsUrl('ws://localhost:8787/'), 'http://localhost:8787/reports');
  for (const invalid of ['xyz', 'https://example.org', 'ws://user:pass@example.org']) {
    assert.equal(deriveReportsUrl(invalid), null);
  }
});

test('sanitização limita bytes e preserva amostras e eventos recentes sem texto livre', () => {
  const secret = 'privado';
  const recentSamples = Array.from({ length: 800 }, (_, fps) => ({
    fps, title: secret, source: secret, media: secret, codec: secret, connectionState: 'connected',
    iceConnectionState: 'completed', bitrateKbps: 12000, rttMs: 23, framesDropped: 1,
    width: 1920, height: 1080, decodedFps: 60, capturedFps: 60, sentFps: 60, targetFps: 60,
    jitterBufferDelayMs: 5, packetsLostDelta: 0, freezeDurationDeltaMs: 0, packetLossPct: 0
  }));
  const recentEvents = Array.from({ length: 300 }, (_, line) => ({
    event: 'JS_ERROR', details: { line, message: 'C:\\Users\\privado\\app.js', source: '/home/privado' }
  }));
  const body = sanitizeReport({ recentSamples, recentEvents, context: secret, video: secret.repeat(50000) });
  assert.ok(Buffer.byteLength(body) <= 180000);
  assert.ok(!body.includes(secret));
  const report = JSON.parse(body);
  assert.ok(report.recentSamples.length < 600);
  assert.equal(report.recentSamples.at(-1).fps, 799);
  assert.equal(report.recentEvents.at(-1).line, 299);
  assert.equal(report.recentSamples.at(-1).framesDropped, 1);
});

test('opt-out persistido impede envio, limpa pendência e cancela requisição em curso', async t => {
  let calls = 0;
  const { service, store, userData } = setup(t, (_, { signal }) => new Promise((resolve, reject) => {
    calls++;
    signal.addEventListener('abort', () => reject(new Error('abort')));
  }));
  assert.equal(store.getProfile().autoTelemetryEnabled, true);
  service.record({ event: 'JS_ERROR' });
  const sending = service.send();
  store.updateProfile({ autoTelemetryEnabled: false });
  assert.equal(new IdentityStore(userData).getProfile().autoTelemetryEnabled, false);
  fs.writeFileSync(service.pendingFile, 'invalid');
  service.restore();
  assert.equal(await sending, false);
  assert.equal(await service.send({}, { force: true }), false);
  await service.flush();
  assert.equal(calls, 1);
  assert.equal(fs.existsSync(service.pendingFile), false);
});

test('SHA-256 ignora metadados e bloqueia repetição no ciclo, saída e reinício', async t => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return { ok: true }; };
  const { service, store, userData } = setup(t, fetchImpl);
  await service.send();
  service.record({ title: 'privado' }, true);
  await service.send();
  service.record({ event: 'ICE_FAILED' });
  service.record({ event: 'JS_ERROR' });
  const old = fs.readFileSync(service.pendingFile);
  assert.equal(calls, 0);
  await service.send();
  assert.match(service.lastSentHash, /^[a-f0-9]{64}$/);
  await service.send({ ...service.report, sentAt: 2, generatedAt: 3 });
  await service.send();
  await service.flush();
  assert.equal(calls, 1);
  fs.writeFileSync(service.pendingFile, old);
  const restarted = new AutoTelemetry({ userData, getProfile: () => store.getProfile(), fetchImpl });
  await restarted.restore();
  assert.equal(calls, 1);
  assert.equal(fs.existsSync(service.pendingFile), false);
  service.record({ event: 'WASAPI_STATUS', wasapiOk: false });
  await service.flush();
  assert.equal(calls, 2);
});

test('stream_end grava sem POST e recupera o histórico na próxima abertura', async t => {
  const posts = [];
  const fetchImpl = async (_, options) => { posts.push(JSON.parse(options.body)); return { ok: true }; };
  const { service, userData, store } = setup(t, fetchImpl);
  for (const event of ['BROADCAST_STARTED','BROADCAST_ENDED','WATCH_STARTED','WATCH_ENDED']) service.record({ event });
  assert.equal(posts.length, 0);
  assert.equal(JSON.parse(fs.readFileSync(service.pendingFile)).recentEvents.length, 4);
  const restarted = new AutoTelemetry({ userData, getProfile: () => store.getProfile(), fetchImpl });
  await restarted.restore();
  await restarted.flush();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].recentEvents.length, 4);
  assert.equal(fs.existsSync(service.pendingFile), false);
});

test('POST em curso é compartilhado e preserva amostra posterior', async t => {
  let finish;
  const { service } = setup(t, () => new Promise(resolve => { finish = resolve; }));
  service.record({ fps: 30 }, true);
  const first = service.send();
  assert.equal(service.send(), first);
  service.record({ fps: 55 }, true);
  finish({ ok: true });
  await first;
  assert.equal(JSON.parse(fs.readFileSync(service.pendingFile)).recentSamples.at(-1).fps, 55);
});

test('minimizeToTray é booleano, desligado por padrão e salvo atomicamente', t => {
  const { store, userData } = setup(t);
  assert.equal(store.getProfile().minimizeToTray, false);
  assert.equal(store.updateProfile({ minimizeToTray: 'true' }).minimizeToTray, false);
  store.updateProfile({ minimizeToTray: true });
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('rename'); });
  assert.throws(() => store.updateProfile({ minimizeToTray: false }), /rename/);
  rename.mock.restore();
  assert.equal(store.getProfile().minimizeToTray, true);
  assert.equal(new IdentityStore(userData).getProfile().minimizeToTray, true);
  assert.deepEqual(fs.readdirSync(userData), ['telazero-profile.json']);
});

test('falha no fechamento deixa JSON sanitizado para o próximo início', async t => {
  const { service } = setup(t, async () => ({ ok: false, status: 503 }));
  service.record({ fps: 60, windowTitle: 'segredo' }, true);
  await service.flush();
  const saved = fs.readFileSync(service.pendingFile, 'utf8');
  assert.ok(!saved.includes('segredo'));
  let sent;
  service.fetch = async (_, options) => { sent = options; return { ok: true }; };
  await service.restore();
  assert.equal(sent.method, 'POST');
  assert.equal(JSON.parse(sent.body).recentSamples[0].fps, 60);
  assert.equal(fs.existsSync(service.pendingFile), false);
});

test('C04: falha no rename propaga o erro e mantém o perfil anterior intacto', t => {
  const { store, userData } = setup(t, async () => ({ ok: true }));
  const before = fs.readFileSync(store.filePath, 'utf8');
  const rename = t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('simulated write failure'), { code: 'EACCES' });
  });
  assert.throws(() => store.updateProfile({ autoTelemetryEnabled: false }), { code: 'EACCES' });
  rename.mock.restore();
  assert.equal(store.getProfile().autoTelemetryEnabled, true);
  assert.equal(fs.readFileSync(store.filePath, 'utf8'), before);
  assert.deepEqual(fs.readdirSync(userData), ['telazero-profile.json']);
  store.updateProfile({ autoTelemetryEnabled: false });
  assert.equal(new IdentityStore(userData).getProfile().autoTelemetryEnabled, false);
});

test('C04: perfil ilegível não é substituído e bloqueia upload e recuperação', async t => {
  const { userData, store } = setup(t);
  fs.writeFileSync(store.filePath, '{bad');
  const unreadable = new IdentityStore(userData);
  let calls = 0;
  const service = new AutoTelemetry({ userData, getProfile: () => unreadable.getProfile(),
    fetchImpl: async () => { calls++; return { ok: true }; } });
  fs.writeFileSync(service.pendingFile, '{}');
  await service.restore();
  assert.equal(await service.send({}, { force: true }), false);
  assert.throws(() => unreadable.updateProfile({ autoTelemetryEnabled: true }));
  assert.equal(calls, 0);
  assert.equal(fs.readFileSync(store.filePath, 'utf8'), '{bad');
  assert.equal(fs.existsSync(service.pendingFile), false);
});

test('I01/I02: preserva códigos e métricas técnicas sem mensagens arbitrárias', () => {
  const details = { reason: 'ICE_FAILED', errorCode: 'HOTSWAP_ABORTED_NO_FRAME', errorName: 'TypeError',
    captureMode: 'wgc-v45', message: 'secret', source: 'C:\\secret' };
  const sample = { fps: 59, codec: 'H264', qualityLimitationReason: 'cpu', freezeCount: 4, rttMs: 25 };
  const body = sanitizeReport({ recentEvents: [
    { event: 'HOTSWAP_FAILED', details },
    { event: 'WASAPI_STATUS', wasapiState: 'helper_error', wasapiMode: 'exclude', errorCode: '0x80070005' },
    { reason: 'secret', codec: 'secret', errorName: 'secret', errorCode: 'secret' }
  ], recentSamples: [sample] });
  const result = JSON.parse(body);
  assert.deepEqual(result.recentSamples[0], sample);
  assert.deepEqual(result.recentEvents[0], { event: 'HOTSWAP_FAILED', reason: 'ICE_FAILED',
    errorCode: 'HOTSWAP_ABORTED_NO_FRAME', errorName: 'TypeError', captureMode: 'wgc-v45' });
  assert.equal(result.recentEvents[1].wasapiState, 'helper_error');
  assert.equal(result.recentEvents[1].wasapiMode, 'exclude');
  assert.equal(result.recentEvents[1].errorCode, '0x80070005');
  assert.ok(!body.includes('secret'));
});

test('I03: fechamento vence fetch que ignora abort, salva a fila e invalida resposta atrasada', { timeout: 3500 }, async t => {
  let release;
  const { service } = setup(t, () => new Promise(resolve => { release = resolve; }));
  service.record({ event: 'ICE_FAILED' });
  service.record({ fps: 31 }, true);
  const start = Date.now();
  await service.flush();
  const elapsed = Date.now() - start;
  assert.ok(elapsed >= 1400 && elapsed < 2600, 'prazo de fechamento: ' + elapsed);
  const pending = JSON.parse(fs.readFileSync(service.pendingFile, 'utf8'));
  assert.equal(pending.recentSamples[0].fps, 31);
  assert.equal(pending.endpoint, 'https://telazero-server.caslu-apps.workers.dev/reports');
  release({ ok: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(fs.existsSync(service.pendingFile));
});

test('I04/I05: um POST por vez e pendência nunca cruza a origem', async t => {
  let release, calls = 0;
  const { service, store } = setup(t, () => {
    calls++;
    return calls === 1 ? new Promise(resolve => { release = resolve; }) : Promise.resolve({ ok: false });
  });
  service.record({ event: 'WATCH_STARTED' });
  const first = service.send();
  service.record({ event: 'WATCH_ENDED' });
  const next = service.send(undefined, { force: true });
  assert.equal(calls, 1);
  release({ ok: true });
  assert.equal(await first, true);
  assert.equal(await next, false);
  assert.equal(calls, 2);
  assert.ok(fs.existsSync(service.pendingFile));
  store.updateProfile({ serverUrl: 'wss://other.example' });
  await service.restore();
  assert.equal(calls, 2);
  assert.equal(fs.existsSync(service.pendingFile), false);
});

test('I12: importação aplica perfil, atualiza a interface e conecta com a identidade restaurada', async t => {
  const { store } = setup(t);
  store.updateProfile({ autoTelemetryEnabled: false });
  const source = fs.readFileSync(path.join(__dirname, '../renderer/js/app.js'), 'utf8');
  const handler = source.slice(source.indexOf('el.btnImportProfile?.addEventListener'), source.indexOf("el.btnSaveSettings.addEventListener"));
  const state = { profile: store.getProfile() };
  const calls = [];
  let importClick;
  require('node:vm').runInNewContext(handler, {
    el: { btnImportProfile: { addEventListener: (_, fn) => { importClick = fn; } } },
    state, window: { ninjaAPI: { importProfile: async () => ({ ok: true,
      profile: store.importBackup({ userId: 'restored-id', displayName: 'Teste', friendCode: 'ABCD' }) }) } },
    renderSelfProfile: () => calls.push(state.profile.displayName),
    connectToSignaling: () => calls.push(state.profile.userId),
    closeModal() {}, showToast() {}
  });
  await importClick();
  assert.deepEqual(calls, ['Teste', 'restored-id']);
  assert.equal(state.profile.autoTelemetryEnabled, false);
});

test('I14: ciclo único de dez minutos mesmo sem transmissão', () => {
  const main = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8');
  const code = main.slice(main.indexOf('let checkpointTimer'), main.indexOf('let tray ='));
  const timers = new Set();
  let sends = 0;
  const context = {
    quitting: false,
    autoTelemetry: { enabled: () => true, send: () => sends++ },
    setInterval(fn, ms) {
      assert.equal(ms, 600000);
      timers.add(fn);
      return fn;
    },
    clearInterval: fn => timers.delete(fn)
  };
  require('node:vm').runInNewContext(code, context);
  context.syncCheckpoints();
  context.syncCheckpoints();
  assert.equal(sends, 0);
  for (const tick of timers) tick();
  assert.equal(sends, 1);
  context.quitting = true;
  context.syncCheckpoints();
  assert.equal(timers.size, 0);
});

test('summary técnico por sessão e WASAPI sem identificadores', async t => {
  const bodies = [];
  const { service } = setup(t, async (_, req) => { bodies.push(JSON.parse(req.body)); return { ok: true }; });
  const secret = 'Lucas 192.168.0.5 window.exe máquina';
  service.setStage({ role: 'both', primary: 'viewer', user: secret });
  service.record({ event: 'WASAPI_STATUS', wasapiOk: true, excludedTargetFound: true,
    audioDeviceChanged: false, processName: secret, device: secret });
  service.record({ role: 'viewer', width: 1920, height: 1080, title: secret }, true);
  service.record({ role: 'broadcaster', width: 2560, height: 1080 }, true);
  await service.send();
  const { sessionTag } = bodies[0].summary;
  assert.match(sessionTag, /^[0-9a-f]{6}$/);
  assert.deepEqual(bodies[0].summary, { role: 'both', resolution: '1920x1080', sessionTag });
  assert.equal(bodies[0].recentEvents[0].excludedTargetFound, true);
  assert.equal(bodies[0].recentEvents[0].audioDeviceChanged, false);
  service.setStage({ role: 'both', primary: 'broadcaster' });
  service.record({ event: 'WASAPI_STATUS', audioDeviceChanged: secret });
  await service.send();
  assert.deepEqual(bodies[1].summary, { role: 'both', resolution: '2560x1080', sessionTag });
  assert.ok(!JSON.stringify(bodies).includes(secret));
  const invalid = JSON.parse(sanitizeReport({ summary: { role: secret, sessionTag: secret },
    recentSamples: [{ role: secret, width: secret, height: 1080 }] }));
  assert.equal(invalid.summary.role, 'idle');
  assert.equal(invalid.summary.resolution, null);
  assert.ok(!JSON.stringify(invalid).includes(secret));
});
