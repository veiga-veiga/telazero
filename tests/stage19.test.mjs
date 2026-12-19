import test from 'node:test';
import assert from 'node:assert/strict';
import { WebRTCManager, configureVideoSender } from '../renderer/js/webrtcManager.js';
import { computeCaptureFpsConstraints, resolveQualityPreset, resolveStreamProfile } from '../renderer/js/sdpUtils.js';

test('WGC e sender recalculam escala, FPS e bitrate por preset', async () => {
  let params = { encodings: [{}] };
  const sender = { getParameters: () => params, setParameters: async p => { params = p; } };
  for (const [height, key, scale, fps, mbps] of [
    [2160, '1080p60', 2, 60, 8], [2160, '1440p30', 1.5, 30, 9],
    [1080, '1080p15', 1, 15, 3.8], [1080, '2160p60', 1, 60, 12]
  ]) {
    assert.equal(computeCaptureFpsConstraints(fps).max, Math.min(120, Math.max(60, fps * 2)));
    await configureVideoSender(sender, resolveQualityPreset(key), resolveStreamProfile('gaming'),
      { getSettings: () => ({ width: height * 16 / 9, height }) });
    assert.deepEqual(params.encodings[0], {
      scaleResolutionDownBy: scale, maxFramerate: fps, maxBitrate: mbps * 1e6
    });
  }
});

test('tetos SDP e WebRTC para Jogo e Texto', () => {
  for (const [resolution, gaming, text] of [['720p', 6500, 5525], ['1080p', 8000, 6800],
    ['1440p', 10000, 8500], ['2160p', 12000, 10000]]) {
    for (const [profile, limit] of [['gaming', gaming], ['text', text]]) {
      for (const fps of [15, 30, 60]) {
        const p = resolveQualityPreset(resolution + fps, null, profile);
        assert.equal(p.maxBitrateBps, p.maxBitrateKbps * 1000);
        assert.ok(p.minBitrateKbps <= p.startBitrateKbps && p.startBitrateKbps <= p.maxBitrateKbps);
        assert.ok(p.maxBitrateKbps <= limit);
        if (fps === 60) assert.equal(p.maxBitrateKbps, limit);
        if (fps === 15) assert.ok(p.maxBitrateKbps >= limit * .45 && p.maxBitrateKbps <= limit * .5);
      }
    }
  }
});

test('invalid_pid mantém vídeo nativo e avisa sobre áudio desligado', async t => {
  const video = { applyConstraints: async ({ frameRate }) => assert.equal(frameRate.max, 120) };
  globalThis.window = { ninjaAPI: { prepareDisplayCapture() {} } };
  globalThis.MediaStream = class { constructor(tracks) { this.tracks = tracks; } };
  navigator.mediaDevices = { getDisplayMedia: async opts => {
    assert.equal(opts.video.frameRate.max, 120);
    assert.equal(opts.video.height, undefined);
    assert.equal(opts.video.width, undefined);
    assert.equal(opts.audio, false);
    return { getVideoTracks: () => [video] };
  } };
  t.after(() => { delete globalThis.window; delete globalThis.MediaStream; delete navigator.mediaDevices; });
  const rtc = { stopLocalBroadcast() {}, _startBroadcasterStatsPolling() {}, audioMixer: {
    init() {}, setSystemAudioEnabled() {}, configureMicrophone() {}, getMixedAudioTrack() {},
    attachWasapiProcessLoopback: async () => ({ ok: false, reason: 'invalid_pid' })
  } };
  const res = await WebRTCManager.prototype.startLocalBroadcast.call(rtc, { audioMode: 'wasapi-exclude' });
  assert.deepEqual(res.stream.tracks, [video]);
  assert.equal(res.systemAudioEnabled, false);
  assert.match(res.audioWarning, /sem áudio do sistema/);
});
