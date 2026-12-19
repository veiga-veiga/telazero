import test from 'node:test';
import assert from 'node:assert/strict';
import { DiagnosticsManager, evaluateViewerDegradation } from '../renderer/js/diagnostics.js';
import { QUALITY_PRESETS } from '../renderer/js/sdpUtils.js';

test('Diagnostics v3 não dispara falsos alertas de FPS ou JitterBuffer quando a tela está parada (1fps, 0% perda, 0 freeze)', () => {
  const diag = new DiagnosticsManager();

  // Simula exatamente o cenário dos logs da v2 (Lucas_GG / Rafael_PC em tela estática)
  const evalRes = diag.recordViewerSample({
    fps: 1,
    width: 1920,
    height: 1080,
    rttMs: 0,
    bitrateKbps: 344,
    jitterMs: 24,
    jitterBufferDelayMs: 1586,
    framesDropped: 0,
    framesDroppedDelta: 0,
    freezeCount: 0,
    freezeDelta: 0,
    freezeDurationDeltaMs: 0,
    packetLossPct: 0,
    packetsLostDelta: 0,
    codec: 'H264',
    candidateType: 'host'
  }, QUALITY_PRESETS['1080p60']);

  assert.equal(evalRes.isLikelyStaticIdle, true);
  assert.equal(evalRes.isDegraded, false);
  assert.equal(diag.counters.fpsDrops, 0);
  assert.equal(diag.counters.jitterBufferSpikes, 0);
  assert.equal(diag.counters.freezeEvents, 0);
});

test('Diagnostics v3 detecta travamento real (freezeCount) e jitter buffer alto em movimento ativo', () => {
  const diag = new DiagnosticsManager();

  // Cenário 1: Freeze real reportado pelo Chromium
  const freezeEval = diag.recordViewerSample({
    fps: 18,
    width: 1920,
    height: 1080,
    rttMs: 15,
    bitrateKbps: 6500,
    jitterMs: 12,
    jitterBufferDelayMs: 110,
    framesDropped: 10,
    framesDroppedDelta: 10,
    freezeCount: 1,
    freezeDelta: 1,
    freezeDurationDeltaMs: 650,
    packetLossPct: 0,
    packetsLostDelta: 0,
    codec: 'H264',
    candidateType: 'srflx'
  }, QUALITY_PRESETS['1080p60']);

  assert.equal(freezeEval.isDegraded, true);
  assert.equal(freezeEval.reason, 'AUTO_VIDEO_FREEZE');
  assert.equal(diag.counters.freezeEvents, 1);
  assert.equal(diag.counters.framesDroppedSpikes, 1);

  // Cenário 2: Jitter buffer inflado durante movimento ativo a 48fps
  const jbEval = evaluateViewerDegradation({
    fps: 48,
    bitrateKbps: 8200,
    jitterBufferDelayMs: 420,
    framesDroppedDelta: 0,
    freezeDelta: 0,
    freezeDurationDeltaMs: 0,
    packetLossPct: 0
  }, QUALITY_PRESETS['1080p60']);

  assert.equal(jbEval.isDegraded, true);
  assert.equal(jbEval.reason, 'AUTO_JITTER_BUFFER');
});

test('Diagnostics v3.2 não dispara falso RESOLUTION_DOWNSCALE em ultrawide 21:9 (1920x810), mas detecta queda real (1280x540)', () => {
  const diag = new DiagnosticsManager();

  // Monitor 2560x1080 limitado a 1920px de largura -> 1920x810 (aspect ratio 21:9 normal)
  diag.recordViewerSample({
    fps: 60,
    width: 1920,
    height: 810,
    rttMs: 1,
    bitrateKbps: 6800,
    jitterMs: 3,
    jitterBufferDelayMs: 22,
    framesDropped: 0,
    framesDroppedDelta: 0,
    freezeCount: 0,
    freezeDelta: 0,
    freezeDurationDeltaMs: 0,
    packetLossPct: 0,
    packetsLostDelta: 0,
    codec: 'H264',
    candidateType: 'host'
  }, QUALITY_PRESETS['1080p60']);

  assert.equal(diag.counters.resDownscales, 0);

  // Queda real de banda para 1280x540 -> ambos abaixo de 85% do alvo 1920x1080
  diag.recordViewerSample({
    fps: 60,
    width: 1280,
    height: 540,
    rttMs: 1,
    bitrateKbps: 1400,
    jitterMs: 4,
    jitterBufferDelayMs: 25,
    framesDropped: 0,
    framesDroppedDelta: 0,
    freezeCount: 0,
    freezeDelta: 0,
    freezeDurationDeltaMs: 0,
    packetLossPct: 0,
    packetsLostDelta: 0,
    codec: 'H264',
    candidateType: 'host'
  }, QUALITY_PRESETS['1080p60']);

  assert.equal(diag.counters.resDownscales, 1);
});
