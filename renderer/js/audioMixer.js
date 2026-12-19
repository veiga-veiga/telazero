/**
 * BroadcastAudioMixer — Mixer WebAudio de baixa latência para o transmissor.
 *
 * Recursos:
 * 1. Combina Áudio do Sistema (Loopback Electron, WASAPI excluindo Discord/call ou VB-Cable)
 *    + Microfone em uma única faixa limpa enviada via WebRTC.
 * 2. Hard Mic Lock (Bloquear Microfone): quando bloqueado, encerra fisicamente a MediaStreamTrack
 *    do microfone (track.stop()) para garantia real de privacidade (luz do mic apaga).
 * 3. Medidor VU em tempo real para feedback visual na interface.
 */
export class BroadcastAudioMixer {
  constructor() {
    this.ctx = null;
    this.destination = null;

    this.systemGain = null;
    this.systemSource = null;
    this.systemStream = null;
    this.wasapiNode = null;
    this.unsubWasapiPcm = null;
    this.pendingByteRemainder = null;

    this.micGain = null;
    this.micSource = null;
    this.micStream = null;
    this.micAnalyser = null;

    this.systemAudioEnabled = true;
    this.micEnabled = false;
    this.micLocked = true;
    this.activeMicDeviceId = '';
  }

  async init() {
    if (!this.ctx) {
      this.ctx = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
      this.destination = this.ctx.createMediaStreamDestination();

      this.systemGain = this.ctx.createGain();
      this.systemGain.gain.value = 1.0;
      this.systemGain.connect(this.destination);

      this.micGain = this.ctx.createGain();
      this.micGain.gain.value = 1.0;
      this.micAnalyser = this.ctx.createAnalyser();
      this.micAnalyser.fftSize = 256;
      this.micGain.connect(this.micAnalyser);
      this.micGain.connect(this.destination);
    }

    if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
    return this.destination.stream;
  }

  /**
   * Anexa faixa de áudio do sistema vinda do loopback nativo do Electron (getDisplayMedia).
   */
  attachDisplayAudioStream(displayStream) {
    this._clearSystemAudio();
    const audioTracks = displayStream ? displayStream.getAudioTracks() : [];
    if (audioTracks.length === 0) return false;

    const audioOnly = new MediaStream(audioTracks);
    this.systemStream = audioOnly;
    this.systemSource = this.ctx.createMediaStreamSource(audioOnly);
    this.systemSource.connect(this.systemGain);
    this.setSystemAudioEnabled(this.systemAudioEnabled);
    return true;
  }

  /**
   * Anexa um dispositivo virtual (ex: VB-Audio Virtual Cable / VoiceMeeter Output)
   * como fonte limpa de áudio do sistema (sem o Discord roteado nele).
   */
  async attachVirtualAudioDevice(deviceId) {
    this._clearSystemAudio();
    const constraints = {
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
        channelCount: 2,
        sampleRate: 48000
      }
    };
    const stream = await navigator.mediaDevices.getUserMedia(constraints);
    this.systemStream = stream;
    this.systemSource = this.ctx.createMediaStreamSource(stream);
    this.systemSource.connect(this.systemGain);
    this.setSystemAudioEnabled(this.systemAudioEnabled);
    return true;
  }

  /**
   * Anexa captura nativa Windows WASAPI Process Loopback (excluindo Discord ou isolando um app).
   */
  async attachWasapiProcessLoopback({ mode, pid, processName }) {
    this._clearSystemAudio();

    await this.ctx.audioWorklet.addModule('./js/pcmWorkletProcessor.js');
    this.wasapiNode = new AudioWorkletNode(this.ctx, 'pcm-ring-buffer-processor', {
      numberOfInputs: 0,
      numberOfOutputs: 1,
      outputChannelCount: [2]
    });
    this.wasapiNode.connect(this.systemGain);

    this.pendingByteRemainder = null;
    this.unsubWasapiPcm = window.ninjaAPI.onWasapiPcmChunk((uint8) => {
      if (!this.wasapiNode) return;
      let bytes = uint8;
      if (this.pendingByteRemainder && this.pendingByteRemainder.length > 0) {
        const merged = new Uint8Array(this.pendingByteRemainder.length + bytes.length);
        merged.set(this.pendingByteRemainder, 0);
        merged.set(bytes, this.pendingByteRemainder.length);
        bytes = merged;
        this.pendingByteRemainder = null;
      }

      // Cada frame estéreo Float32 ocupa 8 bytes (4 bytes L + 4 bytes R)
      const usableBytes = bytes.length - (bytes.length % 8);
      if (usableBytes < bytes.length) {
        this.pendingByteRemainder = bytes.slice(usableBytes);
      }
      if (usableBytes <= 0) return;

      const copy = new Uint8Array(usableBytes);
      copy.set(bytes.subarray(0, usableBytes));
      const floatView = new Float32Array(copy.buffer);
      this.wasapiNode.port.postMessage(floatView, [floatView.buffer]);
    });

    const startRes = await window.ninjaAPI.startWasapiLoopback({ mode, pid, processName });
    if (!startRes.ok) {
      this._clearSystemAudio();
      return startRes;
    }
    this.setSystemAudioEnabled(this.systemAudioEnabled);
    return { ok: true };
  }

  setSystemAudioEnabled(enabled) {
    this.systemAudioEnabled = Boolean(enabled);
    if (this.systemGain && this.ctx) {
      this.systemGain.gain.setTargetAtTime(this.systemAudioEnabled ? 1.0 : 0.0, this.ctx.currentTime, 0.015);
    }
  }

  /**
   * Configura o microfone respeitando o Bloqueio Físico (Hard Mic Lock).
   */
  async configureMicrophone({ enabled, locked, deviceId }) {
    this.micLocked = Boolean(locked);
    if (deviceId !== undefined) this.activeMicDeviceId = deviceId;

    // Se estiver bloqueado ou desativado, encerra fisicamente a track do microfone
    if (this.micLocked || !enabled) {
      this.micEnabled = false;
      this._stopMicHard();
      return { micEnabled: false, micLocked: this.micLocked };
    }

    // Desbloqueado e ativado -> captura microfone com cancelamento de eco ativo
    this.micEnabled = true;
    if (!this.micStream) {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: this.activeMicDeviceId ? { exact: this.activeMicDeviceId } : undefined,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
      this.micStream = stream;
      this.micSource = this.ctx.createMediaStreamSource(stream);
      this.micSource.connect(this.micGain);
    }
    this.micGain.gain.setTargetAtTime(1.0, this.ctx.currentTime, 0.015);
    return { micEnabled: true, micLocked: false };
  }

  /**
   * Retorna nível normalizado (0..1) do microfone para barra VU na interface.
   */
  getMicLevel() {
    if (!this.micAnalyser || !this.micEnabled || this.micLocked) return 0;
    const data = new Uint8Array(this.micAnalyser.frequencyBinCount);
    this.micAnalyser.getByteTimeDomainData(data);
    let maxDev = 0;
    for (let i = 0; i < data.length; i++) {
      const dev = Math.abs(data[i] - 128) / 128;
      if (dev > maxDev) maxDev = dev;
    }
    return Math.min(1, maxDev * 2.4);
  }

  getMixedAudioTrack() {
    if (!this.destination) return null;
    const tracks = this.destination.stream.getAudioTracks();
    return tracks[0] || null;
  }

  _clearSystemAudio() {
    if (this.unsubWasapiPcm) {
      this.unsubWasapiPcm();
      this.unsubWasapiPcm = null;
    }
    if (window.ninjaAPI) {
      window.ninjaAPI.stopWasapiLoopback().catch(() => {});
    }
    if (this.wasapiNode) {
      try { this.wasapiNode.disconnect(); } catch { /* ignore */ }
      this.wasapiNode = null;
    }
    if (this.systemSource) {
      try { this.systemSource.disconnect(); } catch { /* ignore */ }
      this.systemSource = null;
    }
    if (this.systemStream) {
      for (const t of this.systemStream.getTracks()) t.stop();
      this.systemStream = null;
    }
    this.pendingByteRemainder = null;
  }

  _stopMicHard() {
    if (this.micSource) {
      try { this.micSource.disconnect(); } catch { /* ignore */ }
      this.micSource = null;
    }
    if (this.micStream) {
      for (const t of this.micStream.getTracks()) t.stop();
      this.micStream = null;
    }
    if (this.micGain && this.ctx) {
      this.micGain.gain.setTargetAtTime(0.0, this.ctx.currentTime, 0.01);
    }
  }

  destroy() {
    this._clearSystemAudio();
    this._stopMicHard();
    if (this.ctx) {
      this.ctx.close().catch(() => {});
      this.ctx = null;
      this.destination = null;
      this.systemGain = null;
      this.micGain = null;
      this.micAnalyser = null;
    }
  }
}
