'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { IdentityStore } = require('../electron/identityStore');
const { AutoTelemetry } = require('../electron/autoTelemetry');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(__dirname, 'notice-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'telazero');
}

test('Perfil local sem aviso mantém identidade e opt-out, mas deve ver o aviso', t => {
  const dir = fixture(t);
  const old = new IdentityStore(dir);
  const data = old.updateProfile({ autoTelemetryEnabled: false });
  delete data.telemetryNoticeSeen;
  fs.writeFileSync(old.filePath, JSON.stringify(data));
  const store = new IdentityStore(dir);
  assert.equal(store.getProfile().userId, data.userId);
  assert.equal(store.getProfile().autoTelemetryEnabled, false);
  assert.equal(JSON.parse(fs.readFileSync(store.filePath)).telemetryNoticeSeen, false);
  assert.equal(JSON.parse(fs.readFileSync(old.filePath)).telemetryNoticeSeen, false);
});

for (const enabled of [true, false]) {
  test('Primeira abertura, persistência e pendências com envio ' + (enabled ? 'ativado' : 'desativado'), async t => {
    const dir = fixture(t);
    const store = new IdentityStore(dir);
    assert.equal(store.getProfile().telemetryNoticeSeen, false);
    let sends = 0;
    const service = new AutoTelemetry({ userData: dir, getProfile: () => store.getProfile(),
      fetchImpl: async () => { sends++; return { ok: true }; } });
    fs.writeFileSync(service.pendingFile, JSON.stringify({ endpoint: service.endpoint(), recentEvents: [{ event: 'JS_ERROR' }] }));
    await service.restore();
    service.record({ event: 'JS_ERROR' });
    await service.send({}, { force: true });
    await service.flush();
    assert.equal(sends, 0);
    assert.ok(fs.existsSync(service.pendingFile));
    store.saveTelemetryChoice(enabled);
    const saved = new IdentityStore(dir).getProfile();
    assert.equal(saved.telemetryNoticeSeen, true);
    assert.equal(saved.autoTelemetryEnabled, enabled);
    await service.restore();
    assert.equal(sends, Number(enabled));
    assert.equal(fs.existsSync(service.pendingFile), false);
  });
}

test('Modal permanece aberto na falha atômica, permite repetir e sincroniza o toggle', async t => {
  const dir = fixture(t);
  const store = new IdentityStore(dir);
  const state = { profile: store.getProfile() };
  const nodes = {};
  let shown = 0, closed = 0;
  const source = fs.readFileSync(path.join(__dirname, '../renderer/js/app.js'), 'utf8');
  const ctx = { state, window: { ninjaAPI: { saveTelemetryChoice: enabled => store.saveTelemetryChoice(enabled) } },
    document: { getElementById(id) {
      return nodes[id] ??= { focus() {}, classList: { toggle() {} }, showModal() { shown++; }, close() { closed++; } };
    } } };
  vm.runInNewContext(source.slice(source.indexOf('function syncTelemetry()'), source.indexOf('async function bootstrap()')), ctx);
  const waiting = ctx.showTelemetryNotice();
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('EACCES'); });
  await nodes.noticeDisable.onclick();
  rename.mock.restore();
  assert.match(nodes.noticeError.textContent, /EACCES/);
  assert.equal(closed, 0);
  assert.equal(new IdentityStore(dir).getProfile().telemetryNoticeSeen, false);
  await nodes.noticeDisable.onclick();
  await waiting;
  assert.equal(closed, 1);
  assert.equal(nodes.autoTelemetryEnabled.checked, false);
  await ctx.showTelemetryNotice();
  assert.equal(shown, 1);
});

test('NSIS assistido usa aviso do TelaZero em UTF-8 com BOM e CRLF', () => {
  const nsis = require('../package.json').build.nsis;
  assert.equal(nsis.oneClick, false);
  assert.equal(nsis.allowToChangeInstallationDirectory, true);
  assert.equal(nsis.license, 'build/aviso-instalador.txt');
  const bytes = fs.readFileSync(path.join(__dirname, '..', nsis.license));
  assert.equal(bytes.subarray(0, 3).toString('hex'), 'efbbbf');
  const text = bytes.toString('utf8');
  assert.match(text, /Relatórios automáticos de diagnóstico\r\n/);
  assert.match(text, /primeira abertura/);
  assert.doesNotMatch(text, /(?<!\r)\n|\uFFFD/);
});
