'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { IdentityStore } = require('../electron/identityStore');

test('TelaZero armazena perfil exclusivamente em userData sem importar pastas externas', t => {
  const dir = fs.mkdtempSync(path.join(__dirname, 'profile-isolation-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const userData = path.join(dir, 'telazero');
  const external = path.join(dir, 'external-profile');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, 'telazero-profile.json'), JSON.stringify({ displayName: 'Externo' }));
  const current = new IdentityStore(userData, { legacyDirs: [external] });
  assert.equal(current.getProfile().displayName, '');
  assert.equal(current.filePath, path.join(userData, 'telazero-profile.json'));
  assert.deepEqual(fs.readdirSync(userData), ['telazero-profile.json']);
  current.updateProfile({ displayName: 'Local' });
  assert.equal(new IdentityStore(userData).getProfile().displayName, 'Local');
  assert.equal(JSON.parse(fs.readFileSync(path.join(external, 'telazero-profile.json'))).displayName, 'Externo');
});

test('TelaZero distingue live sem espectadores de espera pelo primeiro frame remoto', () => {
  const src = fs.readFileSync(path.join(__dirname, '../renderer/js/app.js'), 'utf8');
  const state = { ownStream: { viewers: [] }, telemetryPanelPinned: true };
  const el = {
    liveTelemetryPanel: { classList: { toggle(_, hidden) { assert.equal(hidden, false); } } },
    remoteVideo: { readyState: 0 }, telBottleneckBadge: { textContent: '—' }, telemetryPill: {}
  };
  const ctx = { state, el };
  vm.runInNewContext(src.slice(src.indexOf('function syncTelemetryWait()'), src.indexOf('function watchFriendInline(')), ctx);
  assert.equal(ctx.syncTelemetryWait(), true);
  assert.equal(el.telBottleneckBadge.textContent, 'Aguardando espectador...');
  state.ownStream.viewers.push({});
  assert.equal(ctx.syncTelemetryWait(), false);
  state.ownStream.viewers.pop();
  ctx.syncTelemetryWait();
  assert.equal(el.telemetryPill.textContent, 'Aguardando espectador...');
  state.watchingFriendId = 'friend';
  ctx.syncTelemetryWait();
  assert.equal(el.telBottleneckBadge.textContent, 'Aguardando vídeo...');
  el.remoteVideo.srcObject = {};
  el.remoteVideo.readyState = 2;
  assert.equal(ctx.syncTelemetryWait(), false);
  assert.notEqual(el.telBottleneckBadge.textContent, 'Aguardando vídeo...');
});

test('bandeja oculta, restaura, sai pelo app e libera o fechamento normal', () => {
  const { EventEmitter } = require('node:events');
  const main = fs.readFileSync(path.join(__dirname, '../electron/main.js'), 'utf8');
  let icon, visible = true, quit = false, prevented = 0;
  class Tray extends EventEmitter {
    constructor(file) { super(); icon = this; assert.ok(fs.existsSync(file)); }
    setToolTip(text) { assert.equal(text, 'TelaZero'); }
    setContextMenu(menu) { this.menu = menu; }
    destroy() { this.destroyed = true; }
  }
  const ctx = {
    Tray, path, __dirname: path.join(__dirname, '../electron'), quitting: false,
    Menu: { buildFromTemplate: items => items }, app: { quit: () => { quit = true; } },
    mainWindow: {
      isDestroyed: () => false, isVisible: () => visible, isMinimized: () => !visible,
      hide() { visible = false; }, restore() { visible = true; }, show() { visible = true; }, focus() {}
    }
  };
  require('node:vm').runInNewContext(main.slice(main.indexOf('let tray ='), main.indexOf('let pendingCaptureConfig')), ctx);
  const event = { preventDefault() { prevented++; } };
  ctx.syncTray(true);
  for (const action of ['click', 'double-click']) {
    ctx.hideToTray(event);
    assert.equal(visible, false);
    icon.emit(action);
    assert.equal(visible, true);
  }
  ctx.hideToTray(event);
  icon.menu[0].click();
  assert.equal(visible, true);
  icon.menu[1].click();
  assert.equal(quit, true);
  ctx.quitting = true;
  ctx.hideToTray(event);
  ctx.syncTray(false);
  assert.equal(icon.destroyed, true);
  ctx.quitting = false;
  ctx.hideToTray(event);
  assert.equal(prevented, 3);
});
