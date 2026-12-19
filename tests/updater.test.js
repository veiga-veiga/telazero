'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { createUpdater, newer, safeRelease } = require('../electron/updater');
const url = 'https://github.com/veiga-veiga/telazero/releases/tag/v1.4.0';

function fixture(options = {}) {
  const events = [];
  const opened = [];
  const client = new EventEmitter();
  const service = createUpdater({
    app: { isPackaged: true, getVersion: () => '1.3.0' },
    portable: false, client, notify: state => events.push(state),
    shell: { openExternal: link => opened.push(link) }, log: () => {},
    ...options
  });
  return { service, client, events, opened };
}

test('SemVer compara prefixo, números, pré-lançamentos e versões inválidas', () => {
  assert.ok(newer('v1.10.0', '1.9.0'));
  assert.ok(newer('1.3.0', '1.3.0-beta.2'));
  for (const tag of ['1.3.0+build', '1.3.0-beta', '1.2.9', 'bad']) assert.equal(newer(tag, '1.3.0'), false);
});

test('Somente releases HTTPS do repositório oficial', () => {
  assert.ok(safeRelease(url));
  for (const link of [url.replace('https', 'http'), url.replace('.com', '.com.evil'),
    url.replace('.com', '.com@evil.com'), url.replace('telazero', 'telazero2'),
    url + '/../evil', url + '%2f..', url + '?next=evil', 'file:///x', null]) {
    assert.equal(safeRelease(link), false);
  }
});

test('Desenvolvimento não inicia consulta nem configura cliente', async () => {
  const { service, events, client } = fixture({ app: { isPackaged: false } });
  await service.check();
  assert.deepEqual(events, []);
  assert.equal(client.autoDownload, undefined);
  assert.equal((await service.check(true)).phase, 'dev');
});

test('NSIS só baixa sob demanda e instala após conclusão', async () => {
  const { service, client, events, opened } = fixture();
  let installs = 0;
  let downloads = 0;
  client.checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: { version: '1.4.0', releaseNotes: 'Notas' } });
  client.downloadUpdate = async () => {
    downloads++;
    client.emit('download-progress', { percent: 51.2 });
    client.emit('update-downloaded');
  };
  client.quitAndInstall = () => installs++;
  assert.equal(client.autoDownload, false);
  assert.equal(client.autoInstallOnAppQuit, true);
  await service.download();
  assert.equal((await service.check()).notes, 'Notas');
  await service.openRelease();
  assert.deepEqual(opened, []);
  service.install();
  assert.equal(installs + downloads, 0);
  await service.download();
  assert.equal(downloads, 1);
  assert.equal(events.at(-2).percent, 51);
  assert.equal(service.snapshot().phase, 'ready');
  service.install();
  assert.equal(installs, 1);
});

test('Portátil só abre release oficial mais recente e nunca usa NSIS', async () => {
  let tag = 'v1.3.0';
  const { service, client, opened } = fixture({ portable: true, request: async endpoint => {
    assert.equal(endpoint, 'https://api.github.com/repos/veiga-veiga/telazero/releases/latest');
    return { ok: true, json: async () => ({ tag_name: tag, html_url: url }) };
  } });
  assert.equal((await service.check()).phase, 'current');
  tag = 'v1.4.0';
  assert.equal((await service.check()).phase, 'available');
  await service.download();
  service.install();
  assert.equal(client.autoDownload, undefined);
  await service.openRelease('https://evil.com');
  assert.deepEqual(opened, [url]);
});

for (const reason of [404, 403, 429, 'offline', 'timeout']) {
  test('Falha silenciosa na inicialização e feedback manual — ' + reason, async () => {
    for (const portable of [true, false]) {
      const fail = async () => { throw new Error(String(reason)); };
      const { service, client } = fixture({ portable, request: typeof reason === 'number'
        ? async () => ({ ok: false, status: reason }) : fail });
      client.checkForUpdates = fail;
      assert.equal((await service.check()).phase, 'idle');
      assert.equal((await service.check(true)).phase, 'error');
    }
  });
}

test('Falha de download permite nova tentativa sem instalar antes da hora', async () => {
  const { client, service } = fixture();
  client.checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: { version: '1.4.0' } });
  client.downloadUpdate = async () => { throw new Error('offline'); };
  await service.check();
  await service.download();
  assert.equal(service.snapshot().phase, 'available');
  assert.equal(service.snapshot().failed, true);
  client.downloadUpdate = async () => client.emit('update-downloaded');
  await service.download();
  assert.equal(service.snapshot().phase, 'ready');
});

test('Resposta da API com URL externa não habilita abertura no navegador', async () => {
  const { service, opened } = fixture({ portable: true, request: async () => ({
    ok: true, json: async () => ({ tag_name: 'v2.0.0', html_url: 'https://example.org' })
  }) });
  assert.equal((await service.check(true)).phase, 'error');
  await service.openRelease();
  assert.deepEqual(opened, []);
});
