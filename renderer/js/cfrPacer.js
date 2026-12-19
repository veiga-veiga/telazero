/**
 * CfrFramePacer v3 Definitiva (Constant Frame Rate Pacer — 15 / 30 / 60 / 120 FPS)
 *
 * Mantém a taxa de quadros constante no FPS escolhido:
 *   • 120 FPS = 8.33 ms  (Jogos em monitores 120Hz/144Hz/240Hz)
 *   •  60 FPS = 16.67 ms (Padrão universal para jogos e desktop fluido)
 *   •  30 FPS = 33.33 ms
 *   •  15 FPS = 66.67 ms
 *
 * Usa WebCodecs GPU Zero-Copy (`MediaStreamTrackProcessor` + `MediaStreamTrackGenerator`)
 * + relógio Phase-Locked em Web Worker imune ao throttling de janela.
 */

const WORKER_CLOCK_SOURCE = `
let timerId = null;
let intervalMs = 1000 / 60;
let nextTick = 0;
let running = false;

function scheduleNext() {
  if (!running) return;
  const now = performance.now();
  const remaining = nextTick - now;
  const fireWindow = Math.min(1.2, intervalMs * 0.14);

  if (remaining <= fireWindow) {
    self.postMessage(now);
    nextTick += intervalMs;
    // Se houve um intervalo perdido, ressincroniza sem rajada
    if (now >= nextTick) {
      nextTick = now + intervalMs;
    }
  }

  const leadMs = Math.min(0.8, intervalMs * 0.1);
  const wait = Math.max(1, Math.floor(nextTick - performance.now() - leadMs));
  timerId = setTimeout(scheduleNext, wait);
}

self.onmessage = (e) => {
  const { cmd, fps } = e.data || {};
  if (cmd === 'start') {
    const safeFps = Math.max(15, Math.min(120, Number(fps) || 60));
    intervalMs = 1000 / safeFps;
    running = true;
    nextTick = performance.now() + intervalMs;
    clearTimeout(timerId);
    scheduleNext();
  } else if (cmd === 'stop') {
    running = false;
    clearTimeout(timerId);
    timerId = null;
  }
};
`;

export function isWebCodecsCfrSupported() {
  return (
    typeof window !== 'undefined' &&
    typeof window.MediaStreamTrackProcessor === 'function' &&
    typeof window.MediaStreamTrackGenerator === 'function' &&
    typeof window.VideoFrame === 'function'
  );
}

export class CfrFramePacer {
  constructor(sourceTrack, targetFps = 60) {
    this.sourceTrack = sourceTrack;
    this.targetFps = Math.max(15, Math.min(120, Number(targetFps) || 60));
    this.frameIntervalMs = 1000 / this.targetFps; // 16.67ms (60fps) ou 8.33ms (120fps)
    this.frameDurationUs = Math.round(1_000_000 / this.targetFps);

    this.mode = 'native';
    this.outputTrack = sourceTrack;
    this._running = false;

    this._processor = null;
    this._reader = null;
    this._generator = null;
    this._writer = null;
    this._worker = null;
    this._workerUrl = null;

    this._latestFrame = null;
    this._latestFrameUsed = false;
    this._writing = false;
    this._nextDue = null;
    this._startPerfMs = 0;
    this._lastTimestampUs = -1;

    this._fallbackVideo = null;
    this._fallbackCanvas = null;
    this._fallbackCtx = null;

    // Telemetria separada: captura bruta do Windows vs cadência CFR entregue ao encoder
    this._metricsWindowStart = performance.now();
    this._windowSourceFrames = 0;
    this._windowEmittedFrames = 0;
    this._windowRepeatedFrames = 0;
    this._rawCaptureFps = 0;
    this._pacedFps = 0;
    this.totalEmitted = 0;
    this.totalRepeated = 0;
  }

  start() {
    if (!this.sourceTrack) return null;
    this._running = true;
    this._startPerfMs = performance.now();
    this._metricsWindowStart = this._startPerfMs;

    if (isWebCodecsCfrSupported()) {
      try {
        this._startWebCodecsMode();
        return this.outputTrack;
      } catch (err) {
        console.warn('[CfrFramePacer] Falha ao iniciar WebCodecs, tentando fallback Canvas:', err.message);
        this._cleanupWebCodecs();
      }
    }

    try {
      this._startCanvasFallbackMode();
      return this.outputTrack;
    } catch (err) {
      console.warn('[CfrFramePacer] Fallback Canvas indisponível, usando track nativa:', err.message);
      this.mode = 'native';
      this.outputTrack = this.sourceTrack;
      return this.outputTrack;
    }
  }

  _startWebCodecsMode() {
    this._processor = new window.MediaStreamTrackProcessor({ track: this.sourceTrack });
    this._generator = new window.MediaStreamTrackGenerator({ kind: 'video' });
    this._reader = this._processor.readable.getReader();
    this._writer = this._generator.writable.getWriter();

    this.mode = 'webcodecs-cfr';
    this.outputTrack = this._generator;

    this._startWorkerClock();
    this._pumpSourceFrames();
  }

  _startWorkerClock() {
    const blob = new Blob([WORKER_CLOCK_SOURCE], { type: 'application/javascript' });
    this._workerUrl = URL.createObjectURL(blob);
    this._worker = new Worker(this._workerUrl);
    this._worker.onmessage = () => {
      this._emitTick();
    };
    this._worker.postMessage({ cmd: 'start', fps: this.targetFps });
  }

  async _pumpSourceFrames() {
    try {
      while (this._running && this._reader) {
        const { value: frame, done } = await this._reader.read();
        if (done) break;
        if (!frame) continue;

        if (!this._running) {
          frame.close();
          break;
        }

        const prev = this._latestFrame;
        this._latestFrame = frame;
        if (prev) prev.close();

        this._latestFrameUsed = false;
        this._windowSourceFrames++;

        // Emite apenas o primeiro frame imediatamente; a cadência contínua fica 100% no relógio único do Worker
        // para evitar rajadas irregulares que acionavam descartes no VideoAdapter do WebRTC.
        if (this.totalEmitted === 0 && !this._writing) {
          this._emitTick();
        }
      }
    } catch {
      // Encerramento normal quando a captura original para
    }
  }

  // Acumula frações de ms. Descarta dívida após pausa, sem drenar ticks em fila.
  _takeSlot(now) {
    const due = this._nextDue ?? now;
    if (now < due - Math.min(1.2, this.frameIntervalMs * 0.14)) return false;
    this._nextDue = due + this.frameIntervalMs;
    if (this._nextDue <= now) this._nextDue = now + this.frameIntervalMs;
    return true;
  }

  async _emitTick() {
    if (!this._running || !this._writer || !this._latestFrame || this._writing) return;

    const now = performance.now();
    if (!this._takeSlot(now)) return;

    this._writing = true;
    let clone = null;
    try {
      let tsUs = Math.round((now - this._startPerfMs) * 1000);
      if (tsUs <= this._lastTimestampUs) {
        tsUs = this._lastTimestampUs + Math.max(1000, Math.round(this.frameDurationUs * 0.5));
      }
      this._lastTimestampUs = tsUs;

      clone = new window.VideoFrame(this._latestFrame, {
        timestamp: tsUs,
        duration: this.frameDurationUs
      });

      const isRepeated = this._latestFrameUsed;
      this._latestFrameUsed = true;
      

      await this._writer.write(clone);
      clone = null;

      this.totalEmitted++;
      this._windowEmittedFrames++;
      if (isRepeated) {
        this.totalRepeated++;
        this._windowRepeatedFrames++;
      }
      this._rollMetricsWindow(now);
    } catch {
      if (clone) {
        try { clone.close(); } catch { /* ignore */ }
      }
    } finally {
      this._writing = false;
    }
  }

  _startCanvasFallbackMode() {
    const settings = this.sourceTrack.getSettings ? this.sourceTrack.getSettings() : {};
    const w = settings.width || 1920;
    const h = settings.height || 1080;

    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = new MediaStream([this.sourceTrack]);
    video.play().catch(() => {});

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });

    const stream = canvas.captureStream(this.targetFps);
    const track = stream.getVideoTracks()[0];

    this._fallbackVideo = video;
    this._fallbackCanvas = canvas;
    this._fallbackCtx = ctx;
    this.mode = 'canvas-cfr';
    this.outputTrack = track;

    const blob = new Blob([WORKER_CLOCK_SOURCE], { type: 'application/javascript' });
    this._workerUrl = URL.createObjectURL(blob);
    this._worker = new Worker(this._workerUrl);
    this._worker.onmessage = () => {
      if (!this._running || !this._fallbackCtx || !this._fallbackVideo) return;
      if (this._fallbackVideo.readyState >= 2 && this._takeSlot(performance.now())) {
        const vw = this._fallbackVideo.videoWidth || w;
        const vh = this._fallbackVideo.videoHeight || h;
        if (canvas.width !== vw || canvas.height !== vh) {
          canvas.width = vw;
          canvas.height = vh;
        }
        this._fallbackCtx.drawImage(this._fallbackVideo, 0, 0, canvas.width, canvas.height);
        this.totalEmitted++;
        this._windowEmittedFrames++;
        this._rollMetricsWindow(performance.now());
      }
    };
    this._worker.postMessage({ cmd: 'start', fps: this.targetFps });
  }

  _rollMetricsWindow(now) {
    const elapsedMs = now - this._metricsWindowStart;
    if (elapsedMs >= 1000) {
      const dt = elapsedMs / 1000;
      this._rawCaptureFps = Math.round(this._windowSourceFrames / dt);
      this._pacedFps = Math.round(this._windowEmittedFrames / dt);
      this._windowSourceFrames = 0;
      this._windowEmittedFrames = 0;
      this._windowRepeatedFrames = 0;
      this._metricsWindowStart = now;
    }
  }

  getMetrics() {
    return {
      mode: this.mode,
      targetFps: this.targetFps,
      frameIntervalMs: Number(this.frameIntervalMs.toFixed(2)),
      sourceFps: this._rawCaptureFps,
      rawCaptureFps: this._rawCaptureFps,
      pacedFps: this._pacedFps,
      totalEmitted: this.totalEmitted,
      totalRepeated: this.totalRepeated
    };
  }

  _cleanupWebCodecs() {
    if (this._worker) {
      try {
        this._worker.postMessage({ cmd: 'stop' });
        this._worker.terminate();
      } catch { /* ignore */ }
      this._worker = null;
    }
    if (this._workerUrl) {
      try { URL.revokeObjectURL(this._workerUrl); } catch { /* ignore */ }
      this._workerUrl = null;
    }
    if (this._reader) {
      try { this._reader.cancel().catch(() => {}); } catch { /* ignore */ }
      this._reader = null;
    }
    if (this._writer) {
      try { this._writer.close().catch(() => {}); } catch { /* ignore */ }
      this._writer = null;
    }
    if (this._latestFrame) {
      try { this._latestFrame.close(); } catch { /* ignore */ }
      this._latestFrame = null;
    }
    if (this._generator) {
      try { this._generator.stop(); } catch { /* ignore */ }
      this._generator = null;
    }
    this._processor = null;
  }

  stop() {
    this._running = false;
    this._cleanupWebCodecs();

    if (this._fallbackVideo) {
      try {
        this._fallbackVideo.pause();
        this._fallbackVideo.srcObject = null;
      } catch { /* ignore */ }
      this._fallbackVideo = null;
    }
    if (this.outputTrack && this.outputTrack !== this.sourceTrack) {
      try { this.outputTrack.stop(); } catch { /* ignore */ }
    }
    this._fallbackCanvas = null;
    this._fallbackCtx = null;
  }
}
