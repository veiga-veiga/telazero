import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { computeCaptureFpsConstraints } from '../renderer/js/sdpUtils.js';
import { DiagnosticsManager } from '../renderer/js/diagnostics.js';
import { WebRTCManager } from '../renderer/js/webrtcManager.js';

const require = createRequire(import.meta.url);
const { createUpdater } = require('../electron/updater.js');

test('WGC capture FPS cap is <= 120 Hz for 60, 30 and 15 fps', () => {
  const c60 = computeCaptureFpsConstraints(60);
  const c30 = computeCaptureFpsConstraints(30);
  const c15 = computeCaptureFpsConstraints(15);
  assert.ok(c60.max <= 120, `expected <= 120, got ${c60.max}`);
  assert.ok(c60.ideal <= 120, `expected ideal <= 120, got ${c60.ideal}`);
  assert.ok(c30.max <= 120, `expected <= 120, got ${c30.max}`);
  assert.ok(c15.max <= 120, `expected <= 120, got ${c15.max}`);
});

test('UI HTML has no hardcoded 1.3.0 and diagnostics uses dynamic version', () => {
  const html = fs.readFileSync(path.resolve('renderer/index.html'), 'utf8');
  assert.equal(html.includes('1.3.0'), false, 'renderer/index.html must not contain hardcoded 1.3.0');
  assert.ok(html.includes('data-app-version'), 'renderer/index.html must include data-app-version placeholders');

  const diag = new DiagnosticsManager();
  diag.appVersion = '1.3.2';
  const summary = diag.buildTextSummary({ displayName: 'Test' });
  assert.ok(summary.includes('TelaZero v1.3.2'), `expected dynamic version in summary, got: ${summary.slice(0, 120)}`);
});

test('Viewer anti-tela-preta retries once and emits BROADCASTER_TIMEOUT', async () => {
  const sent = [];
  const fakeSignaling = new EventTarget();
  fakeSignaling.send = (msg) => { sent.push(msg); return true; };

  const mgr = new WebRTCManager(fakeSignaling, { recordEvent() {} });
  let endedEvent = null;
  mgr.addEventListener('watch-ended', (e) => { endedEvent = e.detail; });

  mgr.watchingBroadcasterId = 'host-1';
  mgr.watchingStreamId = 'stream-1';
  mgr.activeSlot = 'a';
  mgr._watchRetryCount = 0;
  mgr._startWatchTimeoutTimer(25);

  await new Promise((r) => setTimeout(r, 110));
  assert.equal(sent.filter((m) => m.type === 'watch_request').length, 1, 'should retry watch_request once');
  assert.ok(endedEvent, 'should emit watch-ended after retry fails');
  assert.equal(endedEvent.reason, 'BROADCASTER_TIMEOUT');
  assert.ok(endedEvent.message.includes('nao respondeu'));
});

test('Updater schedules periodic background checks and stops cleanly', async () => {
  let checks = 0;
  const updater = createUpdater({
    app: { isPackaged: true, getVersion: () => '1.3.2' },
    shell: { openExternal: async () => {} },
    notify: () => {},
    portable: true,
    request: async () => {
      checks++;
      return {
        ok: true,
        json: async () => ({
          tag_name: '1.3.2',
          html_url: 'https://github.com/veiga-veiga/telazero/releases/tag/1.3.2',
          body: ''
        })
      };
    },
    log: () => {}
  });

  const timer = updater.startPeriodicChecks(30);
  assert.ok(timer, 'periodic timer should be created when packaged');
  await new Promise((r) => setTimeout(r, 95));
  updater.stopPeriodicChecks();
  assert.ok(checks >= 1, `expected at least 1 periodic check, got ${checks}`);
});
