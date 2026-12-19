/**
 * DiagnosticsManager v3 — Coletor contínuo de telemetria WebRTC com detecção real de
 * travamentos (`freezeCount` / `totalFreezesDuration` + delta de `framesDropped`) sem
 * falsos alertas quando a tela do transmissor está estática.
 */

export function evaluateViewerDegradation(sample, targetPreset = { height: 1080, frameRate: 60 }) {
  const targetFps = targetPreset?.frameRate || 60;
  const freezeDelta = sample.freezeDelta || 0;
  const freezeDurationDeltaMs = sample.freezeDurationDeltaMs || 0;
  const framesDroppedDelta = sample.framesDroppedDelta || 0;
  const packetLossPct = sample.packetLossPct || 0;
  const jbMs = sample.jitterBufferDelayMs;
  const fps = sample.fps || 0;
  const bitrateKbps = sample.bitrateKbps || 0;

  // Tela estática / ociosa: poucos quadros com 0% perda, 0 freeze e 0 frame descartado
  const isLikelyStaticIdle = (
    fps > 0 &&
    fps < Math.min(12, targetFps * 0.5) &&
    freezeDelta === 0 &&
    framesDroppedDelta === 0 &&
    packetLossPct === 0
  );

  const hasRealFreeze = freezeDelta > 0 || freezeDurationDeltaMs >= 400;
  const hasFrameDropBurst = framesDroppedDelta >= 8;
  const hasHeavyPacketLoss = packetLossPct >= 5.0;

  // Só considera jitter buffer inflado quando há fluxo ativo de quadros (ignora distorção matemática de 1fps)
  const hasRealJitterBloat = !isLikelyStaticIdle && fps >= Math.min(12, targetFps * 0.5) && jbMs != null && jbMs > 320;

  // Queda real de FPS: apenas quando há sinal de engasgo real (drops, perda, freeze ou jitter alto em cena ativa)
  const hasRealFpsCollapse = (
    !isLikelyStaticIdle &&
    fps > 0 &&
    fps < targetFps * 0.55 &&
    (hasRealFreeze || framesDroppedDelta > 0 || packetLossPct > 0.5 || (jbMs != null && jbMs > 280) || bitrateKbps > 2500)
  );

  let reason = null;
  if (hasRealFreeze) reason = 'AUTO_VIDEO_FREEZE';
  else if (hasFrameDropBurst) reason = 'AUTO_FRAMES_DROPPED';
  else if (hasHeavyPacketLoss) reason = 'AUTO_PACKET_LOSS';
  else if (hasRealJitterBloat) reason = 'AUTO_JITTER_BUFFER';
  else if (hasRealFpsCollapse) reason = 'AUTO_FPS_DROP';

  return {
    isDegraded: Boolean(reason),
    reason,
    isLikelyStaticIdle,
    hasRealFreeze,
    hasFrameDropBurst,
    hasRealJitterBloat,
    hasRealFpsCollapse
  };
}

export class DiagnosticsManager extends EventTarget {
  constructor() {
    super();
    this.startedAt = new Date().toISOString();
    this.maxEvents = 400;
    this.maxSamples = 600; // ~20 minutos em amostras de 2s
    this.events = [];
    this.samples = [];
    this.latestViewerStats = null;
    this.latestBroadcasterStats = null;

    this.counters = {
      freezeEvents: 0,
      framesDroppedSpikes: 0,
      fpsDrops: 0,
      resDownscales: 0,
      highRttSpikes: 0,
      packetLossSpikes: 0,
      jitterBufferSpikes: 0,
      cpuThrottleEvents: 0,
      bandwidthLimitEvents: 0,
      hotSwapsTriggered: 0,
      hotSwapsSucceeded: 0,
      hotSwapsFailed: 0,
      jsErrors: 0
    };

    this._lastAnomalyTs = new Map();
    if (typeof window !== 'undefined') {
      this._installGlobalErrorHandlers();
      this.addEventListener('sample', ({ detail }) => {
        window.ninjaAPI?.submitAutoDiagnostic?.('sample', detail);
      });
    }
  }

  _installGlobalErrorHandlers() {
    window.addEventListener('error', (event) => {
      this.counters.jsErrors++;
      this.recordEvent('error', 'JS_ERROR', {
        errorName: event.error?.name,
        errorCode: event.error?.code,
        message: event.message,
        source: event.filename,
        line: event.lineno,
        col: event.colno
      });
    });

    window.addEventListener('unhandledrejection', (event) => {
      this.counters.jsErrors++;
      const reason = event.reason instanceof Error
        ? `${event.reason.name}: ${event.reason.message}`
        : String(event.reason);
      this.recordEvent('error', 'UNHANDLED_REJECTION', { reason, errorName: event.reason?.name, errorCode: event.reason?.code });
    });
  }

  _emit(type, detail) {
    if (typeof CustomEvent === 'function') {
      this.dispatchEvent(new CustomEvent(type, { detail }));
    } else if (typeof Event === 'function') {
      const ev = new Event(type);
      ev.detail = detail;
      this.dispatchEvent(ev);
    }
  }

  recordEvent(level, event, details = {}) {
    const entry = {
      ts: new Date().toISOString(),
      level,
      event,
      details
    };

    this.events.push(entry);
    if (this.events.length > this.maxEvents) {
      this.events.shift();
    }

    if (typeof window !== 'undefined' && window.ninjaAPI && typeof window.ninjaAPI.appendDiagnosticLog === 'function') {
      window.ninjaAPI.appendDiagnosticLog(entry).catch(() => {});
    }

    this._emit('updated', entry);
  }

  _recordThrottledAnomaly(key, cooldownMs, level, event, details, counterName) {
    const now = Date.now();
    const prev = this._lastAnomalyTs.get(key) || 0;
    if (now - prev < cooldownMs) return;
    this._lastAnomalyTs.set(key, now);
    if (counterName && this.counters[counterName] !== undefined) {
      this.counters[counterName]++;
    }
    this.recordEvent(level, event, details);
  }

  recordViewerSample(sample, targetPreset = { height: 1080, frameRate: 60 }) {
    const evalRes = evaluateViewerDegradation(sample, targetPreset);

    this.latestViewerStats = {
      ...sample,
      isStaticIdle: evalRes.isLikelyStaticIdle,
      ts: new Date().toISOString(),
      role: 'viewer'
    };
    this.samples.push(this.latestViewerStats);
    if (this.samples.length > this.maxSamples) this.samples.shift();

    if (evalRes.hasRealFreeze) {
      this._recordThrottledAnomaly(
        'viewer_freeze', 8000, 'warn', 'VIDEO_FREEZE',
        {
          freezeDelta: sample.freezeDelta,
          freezeDurationDeltaMs: sample.freezeDurationDeltaMs,
          fps: sample.fps,
          codec: sample.codec
        },
        'freezeEvents'
      );
    }

    if (evalRes.hasFrameDropBurst) {
      this._recordThrottledAnomaly(
        'viewer_drops', 10000, 'warn', 'FRAMES_DROPPED_SPIKE',
        {
          framesDroppedDelta: sample.framesDroppedDelta,
          framesDroppedTotal: sample.framesDropped,
          fps: sample.fps
        },
        'framesDroppedSpikes'
      );
    }

    if (evalRes.hasRealFpsCollapse) {
      this._recordThrottledAnomaly(
        'viewer_fps', 10000, 'warn', 'FPS_DROP',
        {
          fps: sample.fps,
          targetFps: targetPreset.frameRate,
          res: `${sample.width}x${sample.height}`,
          codec: sample.codec,
          framesDroppedDelta: sample.framesDroppedDelta || 0
        },
        'fpsDrops'
      );
    }

    const targetHeight = targetPreset?.height || 1080;
    const targetWidth = targetPreset?.width || Math.round(targetHeight * (16 / 9));
    const isBelowHeight = sample.height > 0 && sample.height < targetHeight * 0.85;
    const isBelowWidth = sample.width > 0 ? sample.width < targetWidth * 0.85 : true;
    // Em monitores ultrawide 21:9 (ex.: 1920x810), a largura atinge 1920px; só marca downscale se AMBOS caírem
    if (isBelowHeight && isBelowWidth) {
      this._recordThrottledAnomaly(
        'viewer_res', 10000, 'warn', 'RESOLUTION_DOWNSCALE',
        { width: sample.width, height: sample.height, targetWidth, targetHeight, bitrateKbps: sample.bitrateKbps },
        'resDownscales'
      );
    }

    if (sample.rttMs != null && sample.rttMs > 180) {
      this._recordThrottledAnomaly(
        'viewer_rtt', 15000, 'warn', 'HIGH_RTT',
        { rttMs: sample.rttMs, candidateType: sample.candidateType },
        'highRttSpikes'
      );
    }

    if (sample.packetLossPct != null && sample.packetLossPct > 3.0) {
      this._recordThrottledAnomaly(
        'viewer_loss', 12000, 'warn', 'PACKET_LOSS_SPIKE',
        { packetLossPct: sample.packetLossPct, packetsLostDelta: sample.packetsLostDelta },
        'packetLossSpikes'
      );
    }

    if (evalRes.hasRealJitterBloat) {
      this._recordThrottledAnomaly(
        'viewer_jb', 12000, 'warn', 'HIGH_JITTER_BUFFER',
        { jitterBufferDelayMs: sample.jitterBufferDelayMs, fps: sample.fps },
        'jitterBufferSpikes'
      );
    }

    this._emit('sample', this.latestViewerStats);
    return evalRes;
  }

  recordBroadcasterSample(sample) {
    this.latestBroadcasterStats = { ...sample, ts: new Date().toISOString(), role: 'broadcaster' };
    this.samples.push(this.latestBroadcasterStats);
    if (this.samples.length > this.maxSamples) this.samples.shift();

    if (sample.qualityLimitationReason === 'cpu') {
      this._recordThrottledAnomaly(
        'bc_cpu', 15000, 'warn', 'CPU_THROTTLE',
        { fps: sample.fps, res: `${sample.width}x${sample.height}`, codec: sample.codec },
        'cpuThrottleEvents'
      );
    } else if (sample.qualityLimitationReason === 'bandwidth') {
      this._recordThrottledAnomaly(
        'bc_bw', 15000, 'warn', 'BANDWIDTH_LIMIT',
        { bitrateKbps: sample.bitrateKbps, fps: sample.fps, res: `${sample.width}x${sample.height}` },
        'bandwidthLimitEvents'
      );
    }

    this._emit('sample', this.latestBroadcasterStats);
  }

  recordHotSwapStart(reason) {
    this.counters.hotSwapsTriggered++;
    this.recordEvent('info', 'HOTSWAP_STARTED', { reason });
  }

  recordHotSwapSuccess(reason, durationMs) {
    this.counters.hotSwapsSucceeded++;
    this.recordEvent('info', 'HOTSWAP_COMPLETED', { reason, durationMs });
  }

  recordHotSwapFailure(reason, error) {
    this.counters.hotSwapsFailed++;
    this.recordEvent('error', 'HOTSWAP_FAILED', { reason, error, errorCode: error });
  }

  buildFullReport(extraContext = {}) {
    return {
      sessionStartedAt: this.startedAt,
      context: extraContext,
      counters: { ...this.counters },
      latestViewerStats: this.latestViewerStats,
      latestBroadcasterStats: this.latestBroadcasterStats,
      recentEvents: this.events.slice(-150),
      recentSamples: this.samples.slice(-180)
    };
  }

  buildTextSummary(extraContext = {}) {
    const v = this.latestViewerStats;
    const b = this.latestBroadcasterStats;
    const version = extraContext.appVersion || this.appVersion || 'desconhecida';
    const lines = [
      `=== RELATÓRIO DE DIAGNÓSTICO TelaZero v${version} ===`,
      `Sessão iniciada: ${this.startedAt}`,
      `Usuário: ${extraContext.displayName || '?'} | Layout: ${extraContext.layoutMode || '?'}`,
      `Contadores: Freezes=${this.counters.freezeEvents}, Drops=${this.counters.framesDroppedSpikes}, Quedas FPS=${this.counters.fpsDrops}, Redução Res=${this.counters.resDownscales}, RTT Alto=${this.counters.highRttSpikes}, Perda Pacotes=${this.counters.packetLossSpikes}, JitterBuffer=${this.counters.jitterBufferSpikes}, Gargalo CPU=${this.counters.cpuThrottleEvents}, Gargalo Banda=${this.counters.bandwidthLimitEvents}, HotSwaps=${this.counters.hotSwapsSucceeded}/${this.counters.hotSwapsTriggered}, Erros JS=${this.counters.jsErrors}`
    ];

    if (v) {
      lines.push(
        `Último Espectador: ${v.width}x${v.height} | Capturado=${v.capturedFps ?? '--'}fps | Enviado=${v.sentFps ?? '--'}fps | Decodificado=${v.decodedFps ?? v.fps}fps | ${v.bitrateKbps} kbps | packetsLost=${v.packetsLost ?? 0} (+${v.packetsLostDelta ?? 0}) | Codec=${v.codec || '?'} | Enc=${v.encoderImplementation || '?'} | Dec=${v.decoderImplementation || '?'} | RTT=${v.rttMs ?? '--'}ms | ICE=${v.candidateType || '?'}`
      );
    }
    if (b) {
      const cfrStr = b.cfrMode ? ` | Modo: ${b.cfrMode} (src=${b.sourceFps ?? '?'}fps, paced=${b.pacedFps ?? '?'}fps)` : '';
      lines.push(
        `Último Transmissor: ${b.width}x${b.height} @ ${b.fps}fps | ${b.bitrateKbps} kbps | Codec: ${b.codec || '?'} | Encoder: ${b.encoderImplementation || '?'} | Limitação: ${b.qualityLimitationReason || 'none'}${cfrStr} | Espectadores: ${b.peerCount}`
      );
    }

    const alerts = this.events.filter((e) => e.level === 'warn' || e.level === 'error' || e.event.startsWith('HOTSWAP')).slice(-12);
    if (alerts.length > 0) {
      lines.push('Últimos eventos relevantes:');
      for (const a of alerts) {
        lines.push(`  [${a.ts.slice(11, 19)}] ${a.event}: ${JSON.stringify(a.details)}`);
      }
    } else {
      lines.push('Nenhuma anomalia registrada nesta sessão.');
    }

    return lines.join('\n');
  }
}
