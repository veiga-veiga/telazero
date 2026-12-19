'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { IdentityStore } = require('../electron/identityStore');
const { createSignalingServer } = require('../server/index');

test('TelaZero 1.3.0 usa Electron 45.7+ e empacota wasapi-loopback.exe fora do asar', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.3.0');
  assert.equal(pkg.name, 'telazero');
  assert.equal(pkg.build.productName, 'TelaZero');
  assert.equal(pkg.build.appId, 'com.telazero.desktop');
  assert.match(pkg.devDependencies.electron, /^\^45\./);
  assert.match(pkg.scripts['build:audio-helper'], /native\/wasapi-loopback\/build-windows\.ps1/);
  assert.ok(pkg.build.files.includes('native/wasapi-loopback/bin/**/*'));
  assert.ok(Array.isArray(pkg.build.asarUnpack) && pkg.build.asarUnpack.includes('native/wasapi-loopback/bin/**/*'));
});

test('electron/main.js e preload.js liberam fullscreen, aceleração de vídeo e Modo Host embutido', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(mainSrc, /'fullscreen'/);
  assert.match(mainSrc, /fullscreenable:\s*true/);
  assert.doesNotMatch(mainSrc, /MediaFoundationAV1Encoding/i);
  assert.match(mainSrc, /enable-accelerated-video-encode/);
  assert.match(mainSrc, /enable-accelerated-video-decode/);
  assert.match(mainSrc, /ipcMain\.handle\('window:toggle-fullscreen'/);
  assert.match(mainSrc, /ipcMain\.handle\('host-server:start'/);
  assert.match(mainSrc, /ipcMain\.handle\('host-server:stop'/);
  assert.match(preloadSrc, /toggleFullscreenWindow/);
  assert.match(preloadSrc, /startHostServer/);
  assert.match(preloadSrc, /stopHostServer/);
});

test('electron/main.js mantém WGC nativo ativo no modo padrão wgc-v45 e registra permissionCheckHandler', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(src, /ACTIVE_CAPTURE_ENGINE === 'wgc-v45'/);
  assert.match(src, /CalculateNativeWinOcclusion,AllowWgcScreenZeroHz,AllowWgcWindowZeroHz/);
  assert.match(src, /setPermissionCheckHandler/);
  assert.match(src, /display-capture/);
});

test('IdentityStore migra perfis legados para schema 35 (wgc-v45 + GPU Zero-Copy cfrEnabled=false)', () => {
  for (const legacyEngine of ['wgc', 'dxgi']) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `telazero-v33-${legacyEngine}-`));
    try {
      const profileFile = path.join(tmpDir, 'telazero-profile.json');
      fs.writeFileSync(profileFile, JSON.stringify({
        userId: 'u_legacy',
        displayName: 'Lucas_GG',
        friendCode: 'P489',
        audioPrefs: { cfrEnabled: true, quality: '1080p60' },
        recoveryPrefs: { autoRecoveryEnabled: true, preventiveRefreshMinutes: 0, captureEngine: legacyEngine }
      }), 'utf8');

      const store = new IdentityStore(tmpDir, {});
      const profile = store.getProfile();
      assert.equal(profile.recoveryPrefs.captureEngine, 'wgc-v45');
      assert.equal(profile.audioPrefs.cfrEnabled, false);
      assert.equal(profile.profileSchemaVersion, 35);

      // Após migrado (schema 35), respeita escolha manual do usuário
      store.updateProfile({ audioPrefs: { cfrEnabled: true } });
      const reloaded = new IdentityStore(tmpDir, {}).getProfile();
      assert.equal(reloaded.audioPrefs.cfrEnabled, true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
});

test('createSignalingServer inicia e encerra em porta efêmera com getStatus()', async () => {
  const srv = createSignalingServer({ port: 0, host: '127.0.0.1' });
  await srv.start();
  const st = srv.getStatus();
  assert.equal(st.running, true);
  assert.equal(st.onlineUsers, 0);
  await srv.stop();
  assert.equal(srv.getStatus().running, false);
});

test('seletor oferece H.264 por padrão e VP9 sem AV1', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'index.html'), 'utf8');
  const selector = html.match(/<select id="codecSelect"[\s\S]*?<\/select>/)[0];
  assert.deepEqual([...selector.matchAll(/option value="([^"]+)"/g)].map(m => m[1]), ['h264', 'vp9']);
  assert.match(selector, /value="h264" selected/);
  assert.doesNotMatch(html, /av1/i);
});

test('perfil antigo migra o codec em disco e mantém a identidade e o VP9 explícito', t => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'codec-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new IdentityStore(dir);
  const data = store.getProfile();
  for (const value of ['av1', 'AV1', 'Av1', 'vp9']) {
    data.audioPrefs.preferredCodec = value;
    fs.writeFileSync(store.filePath, JSON.stringify(data));
    const loaded = new IdentityStore(dir);
    const expected = value === 'vp9' ? 'vp9' : 'h264';
    assert.equal(loaded.getProfile().audioPrefs.preferredCodec, expected);
    assert.equal(JSON.parse(fs.readFileSync(store.filePath)).audioPrefs.preferredCodec, expected);
    assert.equal(loaded.getProfile().userId, data.userId);
    assert.equal(loaded.updateProfile({ audioPrefs: { preferredCodec: 'AV1' } }).audioPrefs.preferredCodec, 'h264');
  }
});
