import test from 'node:test';
import assert from 'node:assert/strict';
import { CfrFramePacer } from '../renderer/js/cfrPacer.js';
import { configureVideoSender } from '../renderer/js/webrtcManager.js';
import { resolveQualityPreset, resolveStreamProfile } from '../renderer/js/sdpUtils.js';

for (const hz of [144, 200]) test('CFR 60 com entrada a ' + hz + ' Hz', async t => {
  let now = 0;
  const writes = [];
  t.mock.method(performance, 'now', () => now);
  globalThis.window = { VideoFrame: class {} };
  t.after(() => { delete globalThis.window; });
  const pacer = new CfrFramePacer({}, 60);
  pacer._running = true;
  pacer._writer = { write: async () => writes.push(now) };
  for (let i = 0; i < hz * 10; i++) {
    now = i * 1000 / hz;
    pacer._latestFrame = {};
    await pacer._emitTick();
    assert.ok(pacer.getMetrics().pacedFps <= 61);
  }
  assert.equal(writes.length, 600);
  for (let i = 61; i < writes.length; i++) assert.ok(writes[i] - writes[i-61] >= 1000);
  now += 500;
  for (let i = 0; i < 20; i++) await pacer._emitTick();
  assert.equal(writes.length, 601);
});

test('RTCRtpSender limita 2560x1080 e respeita troca de perfil', async () => {
  let applied;
  const sender = { track: { getSettings: () => ({ width: 2560, height: 1080 }) },
    getParameters: () => ({ encodings: [{ active: true }] }),
    setParameters: async p => { applied = p; } };
  for (const id of ['gaming','text']) {
    await configureVideoSender(sender, resolveQualityPreset('1080p60', null, id), resolveStreamProfile(id));
    assert.equal(applied.encodings[0].maxFramerate, 60);
    assert.equal(applied.encodings[0].maxBitrate, id === 'gaming' ? 8000000 : 6800000);
    assert.equal(applied.degradationPreference, id === 'gaming' ? 'balanced' : 'maintain-resolution');
    assert.equal(applied.encodings[0].active, true);
  }
});
