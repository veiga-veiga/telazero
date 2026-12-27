import { BroadcastAudioMixer } from './audioMixer.js';
import { CfrFramePacer } from './cfrPacer.js';
import { evaluateViewerDegradation } from './diagnostics.js';
import { normalizeVideoCodec, QUALITY_PRESETS, resolveQualityPreset, resolveStreamProfile, boostVideoSdp, selectPreferredVideoCodecs, computeCaptureFpsConstraints, computeSenderMaxFramerate } from './sdpUtils.js';

const DEFAULT_ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' }
];

/**
 * WebRTCManager v4 — Motor P2P Windows GPU 60 FPS constantes:
 *
 * 1. Transmissor (Sender):
 *    - RTCRtpSender.setParameters():
 *        degradationPreference: 'maintain-framerate'
 *        maxFramerate: preset.frameRate (60 por padrão)
 *        maxBitrate: 8_000_000 (1080p60) | 15_000_000 (1440p60) | 20_000_000 (4K60)
 *    - videoTrack.contentHint = 'motion' (prioriza fluidez constante de 60 FPS)
 *    - Priorização dupla de codec GPU (H.264 NVENC/AMF/QuickSync) via setCodecPreferences + SDP m=video
 *    - CfrFramePacer (cadência constante de 16.67ms em 60 FPS) evitando queda para 1–5 FPS em tela parada
 * 2. Receptor (Viewer):
 *    - Prioriza codec GPU no transceiver do Answer para decodificação por hardware (D3D11/DXVA)
 *    - Telemetria unificada a cada 1s combinando:
 *        FPS capturado (sender) | FPS enviado (sender) | FPS decodificado (viewer) | Bitrate | packetsLost
 *        + encoderImplementation / decoderImplementation (GPU vs CPU)
 * 3. Make-Before-Break Hot-Swap + detecção real via freezeCount/framesDroppedDelta sem falsos alertas.
 */
export class WebRTCManager extends EventTarget {
  constructor(signalingClient, diagnostics = null) {
    super();
    this.signaling = signalingClient;
    this.diagnostics = diagnostics;
    this.audioMixer = new BroadcastAudioMixer();

    // Estado do transmissor
    this.localDisplayStream = null;
    this.cfrPacer = null;
    this.composedBroadcastStream = null;
    this.activeStreamId = null;
    this.activeQuality = '1080p60';
    this.activeStreamProfile = 'gaming';
    this.preferredCodec = 'h264';
    this.cfrEnabled = false;
    /** @type {Map<string, RTCPeerConnection>} viewerKey -> PC */
    this.outboundPeers = new Map();
    this.outboundTelemetryChannels = new Map();
    /** @type {Map<string, Array<RTCIceCandidateInit>>} viewerKey -> candidatos ICE pendentes */
    this.pendingOutboundIce = new Map();
    /** @type {Map<string, Array<RTCIceCandidateInit>>} slot -> candidatos ICE pendentes */
    this.pendingInboundIce = new Map();
    /** @type {Map<string, ReturnType<typeof setTimeout>>} slot -> timer de grace period */
    this._disconnectGraceTimers = new Map();
    this.broadcasterStatsTimer = null;
    this._bcPrevBytes = 0;
    this._bcPrevTs = 0;
    this._bcTickCount = 0;

    // Estado do espectador (com suporte a 2 slots simultâneos para Make-Before-Break Hot-Swap)
    this.watchingBroadcasterId = null;
    this.watchingStreamId = null;
    this.watchingQuality = '1080p60';
    this.activeSlot = 'a';
    this.standbySlot = null;
    this.hotSwapInProgress = false;
    this.hotSwapStartTs = 0;
    this.hotSwapReason = '';
    this.hotSwapTimeout = null;
    this.retireTimer = null;
    this.watchGeneration = 0;
    this.lastHotSwapCompletedTs = 0;
    this._iceFailedRetryCount = 0;
    this._iceFailedRetryTimer = null;
    this._iceFailedTimeoutTimer = null;
    this.hotSwapFrameTimeoutMs = 12000;
    this.iceFailedTimeoutMs = 15000;
    this.iceFailedMaxRetries = 2;
    this.iceFailedBackoffMs = [2000, 4000];
    /** @type {Map<string, { pc: RTCPeerConnection, stream: MediaStream }>} slot -> entry */
    this.inboundSlots = new Map();

    // Última telemetria recebida do transmissor (FPS capturado, FPS enviado, Encoder GPU/CPU)
    this.remoteSenderTelemetry = null;

    // Auto-recovery e renovação preventiva
    this.autoRecoveryEnabled = true;
    this.preventiveRefreshMinutes = 0;
    this.preventiveTimer = null;
    this._degradedConsecutiveSamples = 0;

    // Acumuladores delta do espectador
    this.statsInterval = null;
    this._viewerTickCount = 0;
    this._resetViewerDeltaCounters();

    this._bindSignalingEvents();
  }

  _resetViewerDeltaCounters() {
    this._lastBytes = 0;
    this._lastStatsTs = 0;
    this._lastPacketsLost = 0;
    this._lastPacketsRecv = 0;
    this._lastJbDelay = 0;
    this._lastJbEmitted = 0;
    this._lastFramesDropped = 0;
    this._lastFreezeCount = 0;
    this._lastTotalFreezesDuration = 0;
  }

  setRecoveryConfig({ autoRecoveryEnabled, preventiveRefreshMinutes, preferredCodec } = {}) {
    if (typeof autoRecoveryEnabled === 'boolean') this.autoRecoveryEnabled = autoRecoveryEnabled;
    if (typeof preventiveRefreshMinutes === 'number') {
      this.preventiveRefreshMinutes = preventiveRefreshMinutes;
      this._resetPreventiveTimer();
    }
    if (typeof preferredCodec === 'string') this.preferredCodec = normalizeVideoCodec(preferredCodec);
  }

  _bindSignalingEvents() {
    this.signaling.addEventListener('watch_request', async (e) => {
      const { streamId, viewerKey } = e.detail;
      if (!this.composedBroadcastStream || streamId !== this.activeStreamId) return;
      await this._createOutboundOffer(viewerKey, streamId);
    });

    this.signaling.addEventListener('watch_stop', (e) => {
      this._closeOutboundPeer(e.detail.viewerKey);
    });

    this.signaling.addEventListener('rtc_offer', async (e) => {
      const { fromUserId, streamId, sdp, slot = 'a' } = e.detail;
      if (fromUserId !== this.watchingBroadcasterId || (streamId && this.watchingStreamId && streamId !== this.watchingStreamId)) return;
      if (slot !== this.activeSlot && slot !== this.standbySlot) return;
      this._clearWatchStartTimer();
      await this._handleIncomingOffer(fromUserId, streamId, sdp, slot);
    });

    this.signaling.addEventListener('rtc_answer', async (e) => {
      const { viewerKey, sdp, streamId } = e.detail;
      if (streamId && streamId !== this.activeStreamId) return;
      const pc = this.outboundPeers.get(viewerKey);
      if (!pc) return;
      try {
        const preset = resolveQualityPreset(this.activeQuality);
        const boostedSdp = {
          type: sdp.type,
          sdp: boostVideoSdp(sdp.sdp, preset, this.preferredCodec)
        };
        await pc.setRemoteDescription(new RTCSessionDescription(boostedSdp));
        if (this.outboundPeers.get(viewerKey) !== pc) return;
        await this._drainPendingIce(pc, this.pendingOutboundIce, viewerKey);
      } catch (err) {
        this.diagnostics?.recordEvent('error', 'RTC_ANSWER_ERROR', { viewerKey, error: err.message, errorName: err.name, errorCode: err.code });
      }
    });

    this.signaling.addEventListener('rtc_ice', async (e) => {
      const { viewerKey, fromUserId, streamId, candidate, slot = 'a' } = e.detail;
      if (!candidate) return;
      // O relay pode incluir viewerKey nos dois sentidos, inclusive em lives simultâneas.
      const matchesWatch = !!this.watchingBroadcasterId && fromUserId === this.watchingBroadcasterId;
      const inbound = matchesWatch && (streamId
        ? streamId === this.watchingStreamId
        : !this.outboundPeers.has(viewerKey));
      try {
        if (inbound) {
          if (slot !== this.activeSlot && slot !== this.standbySlot) return;
          const pc = this.inboundSlots.get(slot)?.pc;
          if (!pc?.remoteDescription) {
            this._queuePendingIce(this.pendingInboundIce, slot, candidate, 'inbound');
            return;
          }
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        } else if (viewerKey && (!streamId || streamId === this.activeStreamId)) {
          const pc = this.outboundPeers.get(viewerKey);
          if (!pc?.remoteDescription) {
            this._queuePendingIce(this.pendingOutboundIce, viewerKey, candidate, 'outbound');
            return;
          }
          await pc.addIceCandidate(new RTCIceCandidate(candidate));
        }
      } catch {
        // candidatos ICE tardios após troca de slot são ignorados normalmente
      }
    });

    // Telemetria em tempo real vinda do transmissor (FPS capturado + FPS enviado + Encoder GPU/CPU)
    this.signaling.addEventListener('stream_telemetry', (e) => {
      const detail = e.detail || {};
      if (detail.fromUserId !== this.watchingBroadcasterId) return;
      this.remoteSenderTelemetry = {
        ...detail,
        receivedAt: Date.now()
      };
    });

    this.signaling.addEventListener('watch_denied', (e) => {
      if (e.detail.broadcasterId !== this.watchingBroadcasterId) return;
      if (this.hotSwapInProgress && e.detail.slot && e.detail.slot === this.standbySlot && e.detail.reason === 'NOT_LIVE') {
        this._abortHotSwap('NOT_LIVE');
      }
      const reason = e.detail.reason;
      this.stopWatching(false);
      this._emit('watch-ended', { broadcasterId: e.detail.broadcasterId, reason });
    });
  }

  /**
   * Inicia captura de tela/janela + áudio configurado para 60 FPS constantes no Windows
   * (contentHint = 'motion', CfrFramePacer 16.67ms, GPU H.264, maintain-framerate).
   */
  async startLocalBroadcast({
    sourceId,
    quality = '1080p60',
    streamProfile = 'gaming',
    preferredCodec = 'h264',
    cfrEnabled = false,
    audioMode = 'system-loopback',
    systemAudioEnabled = true,
    wasapiPid = null,
    wasapiProcessName = '',
    virtualDeviceId = '',
    micEnabled = false,
    micLocked = true,
    micDeviceId = ''
  }) {
    this.stopLocalBroadcast();
    this.activeQuality = quality;
    this.activeStreamProfile = streamProfile || 'gaming';
    this.preferredCodec = normalizeVideoCodec(preferredCodec);
    this.cfrEnabled = Boolean(cfrEnabled);
    const profileSpec = resolveStreamProfile(this.activeStreamProfile);
    const preset = resolveQualityPreset(quality, null, this.activeStreamProfile);

    const useElectronLoopback = systemAudioEnabled && audioMode === 'system-loopback';

    await window.ninjaAPI.prepareDisplayCapture({
      sourceId,
      captureSystemLoopback: useElectronLoopback
    });

    // WGC captura na resolução nativa. O sender limita resolução e FPS de saída.
    const captureFps = computeCaptureFpsConstraints(preset.frameRate);

    const displayStream = await navigator.mediaDevices.getDisplayMedia({
      video: {
        frameRate: { ideal: captureFps.ideal, max: captureFps.max }
      },
      audio: useElectronLoopback ? {
        restrictOwnAudio: true,
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false
      } : false
    });

    this.localDisplayStream = displayStream;

    const rawVideoTrack = displayStream.getVideoTracks()[0];
    let outputVideoTrack = rawVideoTrack;
    let cfrMode = 'native';

    if (rawVideoTrack) {
      // Oversampling Nyquist (>= 2x) para WGC no Windows 10/11 (crbug.com/1463927):
      // 1) Tenta min=120 / ideal=144 em 60 FPS (ou 60/75 em 30 FPS) para eliminar perda por batimento
      // 2) Fallback automático para min=60 (ou 30) em monitores de 60 Hz
      // 3) Fallback apenas ideal/max
      const fpsTiers = [
        { min: captureFps.boostMin, ideal: captureFps.ideal, max: captureFps.max },
        { min: captureFps.min, ideal: captureFps.ideal, max: captureFps.max },
        { ideal: captureFps.ideal, max: captureFps.max }
      ];
      for (const fr of fpsTiers) {
        try {
          await rawVideoTrack.applyConstraints({
            frameRate: fr
          });
          break;
        } catch { /* tenta próximo fallback compatível com o monitor */ }
      }

      rawVideoTrack.onended = () => {
        this._emit('local-capture-ended', {});
      };

      // Cadência constante (16.67ms em 60 FPS) via GPU Zero-Copy WebCodecs
      if (this.cfrEnabled) {
        this.cfrPacer = new CfrFramePacer(rawVideoTrack, preset.frameRate);
        outputVideoTrack = this.cfrPacer.start();
        cfrMode = this.cfrPacer.mode;
      }

      // Aplica contentHint do perfil ativo: 'motion' (Jogo/Híbrido) ou 'detail' (Texto/Desktop)
      if ('contentHint' in rawVideoTrack) rawVideoTrack.contentHint = profileSpec.contentHint;
      if (outputVideoTrack && 'contentHint' in outputVideoTrack) outputVideoTrack.contentHint = profileSpec.contentHint;
    }

    await this.audioMixer.init();
    this.audioMixer.setSystemAudioEnabled(systemAudioEnabled);

    let audioWarning = null;
    if (systemAudioEnabled) {
      if (audioMode === 'system-loopback') {
        this.audioMixer.attachDisplayAudioStream(displayStream);
      } else if (audioMode === 'wasapi-exclude' || audioMode === 'wasapi-include') {
        const res = await this.audioMixer.attachWasapiProcessLoopback({
          mode: audioMode === 'wasapi-include' ? 'include' : 'exclude',
          pid: wasapiPid,
          processName: wasapiProcessName
        });
        if (!res.ok && res.reason === 'invalid_pid') {
          systemAudioEnabled = false;
          this.audioMixer.setSystemAudioEnabled(false);
          audioWarning = 'WASAPI sem processo válido. Transmissão iniciada sem áudio do sistema.';
          this.diagnostics?.recordEvent('warn', 'WASAPI_VIDEO_FALLBACK', { audioMode, errorCode: res.reason });
        } else if (!res.ok) throw Object.assign(new Error(res.message || 'Captura WASAPI cancelada.'), { code: res.reason });
      } else if (audioMode === 'virtual-device' && virtualDeviceId) {
        await this.audioMixer.attachVirtualAudioDevice(virtualDeviceId);
      }
    }

    await this.audioMixer.configureMicrophone({
      enabled: micEnabled,
      locked: micLocked,
      deviceId: micDeviceId
    });

    const composedTracks = [];
    if (outputVideoTrack) composedTracks.push(outputVideoTrack);
    const mixedAudioTrack = this.audioMixer.getMixedAudioTrack();
    if (mixedAudioTrack) composedTracks.push(mixedAudioTrack);

    this.composedBroadcastStream = new MediaStream(composedTracks);
    this._startBroadcasterStatsPolling();

    this.diagnostics?.recordEvent('info', 'BROADCAST_STARTED', {
      quality,
      streamProfile: profileSpec.id,
      targetFps: preset.frameRate,
      captureFpsRequested: captureFps,
      senderMaxFramerate: computeSenderMaxFramerate(preset.frameRate),
      maxBitrateBps: preset.maxBitrateBps,
      degradationPreference: profileSpec.degradationPreference,
      contentHint: outputVideoTrack?.contentHint || profileSpec.contentHint,
      cfrEnabled: this.cfrEnabled,
      cfrMode,
      preferredCodec: this.preferredCodec,
      audioMode,
      wasapiPid,
      wasapiProcessName,
      systemAudioEnabled,
      micEnabled,
      micLocked,
      captureSettings: rawVideoTrack?.getSettings ? rawVideoTrack.getSettings() : {}
    });

    return { stream: this.composedBroadcastStream, audioWarning, cfrMode, systemAudioEnabled };
  }

  setActiveStreamId(streamId) {
    this.activeStreamId = streamId;
  }

  async setMicState({ enabled, locked, deviceId }) {
    return this.audioMixer.configureMicrophone({ enabled, locked, deviceId });
  }

  setSystemAudioEnabled(enabled) {
    this.audioMixer.setSystemAudioEnabled(enabled);
  }

  /**
   * Alterna o perfil de transmissão (🎮 Jogo / ⚖️ Híbrido / 📄 Texto) AO VIVO
   * sem derrubar espectadores nem gerar tela preta.
   */
  async setLiveStreamProfile(profileId = 'gaming') {
    const profileSpec = resolveStreamProfile(profileId);
    this.activeStreamProfile = profileSpec.id;
    const preset = resolveQualityPreset(this.activeQuality, null, profileSpec.id);

    const rawTrack = this.localDisplayStream?.getVideoTracks?.()[0];
    const outTrack = this.composedBroadcastStream?.getVideoTracks?.()[0];
    if (rawTrack && 'contentHint' in rawTrack) rawTrack.contentHint = profileSpec.contentHint;
    if (outTrack && 'contentHint' in outTrack) outTrack.contentHint = profileSpec.contentHint;

    let updatedPeers = 0;
    for (const pc of this.outboundPeers.values()) {
      const videoSender = pc.getSenders().find((s) => s.track && s.track.kind === 'video');
      if (!videoSender) continue;
      try {
        await configureVideoSender(videoSender, preset, profileSpec, rawTrack);
        updatedPeers++;
      } catch { /* ignora se peer estiver fechando */ }
    }

    this.diagnostics?.recordEvent('info', 'LIVE_PROFILE_CHANGED', {
      streamProfile: profileSpec.id,
      contentHint: profileSpec.contentHint,
      degradationPreference: profileSpec.degradationPreference,
      maxBitrateBps: preset.maxBitrateBps,
      updatedPeers
    });

    return { profile: profileSpec, preset, updatedPeers };
  }

  getMicLevel() {
    return this.audioMixer.getMicLevel();
  }

  stopLocalBroadcast() {
    if (this.composedBroadcastStream) this.diagnostics?.recordEvent('info', 'BROADCAST_ENDED');
    clearInterval(this.broadcasterStatsTimer);
    this.broadcasterStatsTimer = null;
    this._bcPrevBytes = 0;
    this._bcPrevTs = 0;
    this._bcTickCount = 0;

    for (const viewerKey of Array.from(this.outboundPeers.keys())) {
      this._closeOutboundPeer(viewerKey);
    }
    this.pendingOutboundIce.clear();
    this.audioMixer.destroy();

    if (this.cfrPacer) {
      this.cfrPacer.stop();
      this.cfrPacer = null;
    }

    if (this.localDisplayStream) {
      for (const t of this.localDisplayStream.getTracks()) t.stop();
      this.localDisplayStream = null;
    }
    this.composedBroadcastStream = null;
    this.activeStreamId = null;
  }

  async _createOutboundOffer(viewerKey, streamId) {
    if (this.outboundPeers.has(viewerKey)) this._closeOutboundPeer(viewerKey);

    const profileSpec = resolveStreamProfile(this.activeStreamProfile);
    const preset = resolveQualityPreset(this.activeQuality, null, profileSpec.id);
    const pc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS, iceCandidatePoolSize: 4 });
    this.outboundPeers.set(viewerKey, pc);

    // Canal P2P leve para telemetria de FPS/encoder sem gastar mensagens do servidor Cloudflare
    try {
      const dc = pc.createDataChannel('telazero-telemetry', { ordered: false, maxRetransmits: 0 });
      this.outboundTelemetryChannels.set(viewerKey, dc);
    } catch { /* fallback silencioso */ }

    for (const track of this.composedBroadcastStream.getTracks()) {
      const sender = pc.addTrack(track, this.composedBroadcastStream);
      if (track.kind === 'video') {
        // Prioriza codec acelerado por GPU (H.264 NVENC/AMF/QuickSync)
        try {
          const transceiver = pc.getTransceivers().find((t) => t.sender === sender);
          if (transceiver && typeof transceiver.setCodecPreferences === 'function' && RTCRtpSender.getCapabilities) {
            const caps = RTCRtpSender.getCapabilities('video');
            if (caps && caps.codecs) {
              transceiver.setCodecPreferences(selectPreferredVideoCodecs(caps.codecs, this.preferredCodec));
            }
          }
        } catch {
          // fallback automático se o codec preferido não for suportado
        }

        try {
          await configureVideoSender(sender, preset, profileSpec, this.localDisplayStream?.getVideoTracks()[0]);
        } catch (error) {
          this._closeOutboundPeer(viewerKey);
          this.diagnostics?.recordEvent('error', 'VIDEO_LIMITS_FAILED', { errorName: error.name });
          return;
        }
      }
    }

    pc.onicecandidate = (event) => {
      if (this.outboundPeers.get(viewerKey) !== pc) return;
      if (event.candidate) {
        this.signaling.send({
          type: 'rtc_ice',
          targetViewerKey: viewerKey,
          streamId,
          candidate: event.candidate
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') this.diagnostics?.recordEvent('error', 'ICE_FAILED');
    };
    pc.onconnectionstatechange = () => {
      if (this.outboundPeers.get(viewerKey) !== pc) return;
      if (pc.connectionState === 'failed' && pc.iceConnectionState !== 'failed') this.diagnostics?.recordEvent('error', 'ICE_FAILED');
      if (pc.connectionState === 'failed' || pc.connectionState === 'closed') {
        this._closeOutboundPeer(viewerKey);
      }
    };

    const rawOffer = await pc.createOffer();
    const boostedOffer = {
      type: rawOffer.type,
      sdp: boostVideoSdp(rawOffer.sdp, preset, this.preferredCodec)
    };
    await pc.setLocalDescription(boostedOffer);
    if (this.outboundPeers.get(viewerKey) !== pc) return;

    this.signaling.send({
      type: 'rtc_offer',
      targetViewerKey: viewerKey,
      streamId,
      sdp: pc.localDescription
    });
  }

  _closeOutboundPeer(viewerKey) {
    this.pendingOutboundIce.delete(viewerKey);
    const dc = this.outboundTelemetryChannels.get(viewerKey);
    if (dc) {
      try { dc.close(); } catch { /* ignore */ }
      this.outboundTelemetryChannels.delete(viewerKey);
    }
    const pc = this.outboundPeers.get(viewerKey);
    if (pc) {
      try { pc.close(); } catch { /* ignore */ }
      this.outboundPeers.delete(viewerKey);
    }
  }

  _startBroadcasterStatsPolling() {
    clearInterval(this.broadcasterStatsTimer);
    this._bcTickCount = 0;

    // Poll a cada 1 segundo para telemetria responsiva em tempo real (capturado vs enviado)
    this.broadcasterStatsTimer = setInterval(async () => {
      this._bcTickCount++;
      const cfrMetrics = this.cfrPacer ? this.cfrPacer.getMetrics() : null;
      const preset = resolveQualityPreset(this.activeQuality);
      const firstPc = this.outboundPeers.values().next().value;

      if (!firstPc) {
        if (cfrMetrics) {
          this._emit('broadcaster-stats', {
            fps: cfrMetrics.pacedFps || 0,
            capturedFps: cfrMetrics.pacedFps || 0,
            rawCaptureFps: cfrMetrics.rawCaptureFps || 0,
            pacedFps: cfrMetrics.pacedFps || 0,
            sentFps: 0,
            targetFps: preset.frameRate,
            cfrMode: cfrMetrics.mode,
            width: preset.width,
            height: preset.height,
            bitrateKbps: 0,
            qualityLimitationReason: 'none',
            codec: this.preferredCodec.toUpperCase(),
            encoderImplementation: '',
            powerEfficientEncoder: null,
            peerCount: 0
          });
        }
        return;
      }

      try {
        const stats = await firstPc.getStats();
        const codecs = new Map();
        let outboundVideo = null;
        let mediaSourceVideo = null;
        let remoteInboundVideo = null;

        stats.forEach((r) => {
          if (r.type === 'codec') codecs.set(r.id, r.mimeType);
          else if (r.type === 'outbound-rtp' && r.kind === 'video') outboundVideo = r;
          else if (r.type === 'media-source' && r.kind === 'video') mediaSourceVideo = r;
          else if (r.type === 'remote-inbound-rtp' && r.kind === 'video') remoteInboundVideo = r;
        });

        let sentFps = 0;
        let width = 0;
        let height = 0;
        let bitrateKbps = 0;
        let qualityLimitationReason = 'none';
        let encoderImplementation = '';
        let powerEfficientEncoder = null;
        let codec = '';

        if (outboundVideo) {
          sentFps = Math.round(outboundVideo.framesPerSecond || 0);
          width = outboundVideo.frameWidth || 0;
          height = outboundVideo.frameHeight || 0;
          qualityLimitationReason = outboundVideo.qualityLimitationReason || 'none';
          encoderImplementation = outboundVideo.encoderImplementation || '';
          if (typeof outboundVideo.powerEfficientEncoder === 'boolean') {
            powerEfficientEncoder = outboundVideo.powerEfficientEncoder;
          }
          if (outboundVideo.codecId && codecs.has(outboundVideo.codecId)) {
            codec = codecs.get(outboundVideo.codecId).replace('video/', '');
          }
          if (this._bcPrevTs && outboundVideo.bytesSent >= this._bcPrevBytes) {
            const dt = (outboundVideo.timestamp - this._bcPrevTs) / 1000;
            if (dt > 0) bitrateKbps = Math.round(((outboundVideo.bytesSent - this._bcPrevBytes) * 8) / dt / 1000);
          }
          this._bcPrevBytes = outboundVideo.bytesSent || 0;
          this._bcPrevTs = outboundVideo.timestamp;
        }

        // FPS capturado: prioriza media-source.framesPerSecond (real entrando no WebRTC) ou CFR pacedFps
        const mediaSourceFps = mediaSourceVideo?.framesPerSecond != null
          ? Math.round(mediaSourceVideo.framesPerSecond)
          : null;
        const rawCaptureFps = cfrMetrics ? cfrMetrics.rawCaptureFps : (mediaSourceFps ?? sentFps);
        const pacedFps = cfrMetrics && cfrMetrics.mode !== 'native' ? cfrMetrics.pacedFps : (mediaSourceFps ?? sentFps);
        const capturedFps = mediaSourceFps != null ? mediaSourceFps : pacedFps;
        const remotePacketsLost = remoteInboundVideo?.packetsLost ?? null;

        const sample = {
          connectionState: firstPc.connectionState,
          iceConnectionState: firstPc.iceConnectionState,
          fps: sentFps,
          capturedFps,
          rawCaptureFps,
          pacedFps,
          sentFps,
          targetFps: preset.frameRate,
          streamProfile: this.activeStreamProfile,
          width,
          height,
          bitrateKbps,
          qualityLimitationReason,
          codec,
          encoderImplementation,
          powerEfficientEncoder,
          remotePacketsLost,
          cfrMode: cfrMetrics ? cfrMetrics.mode : 'native',
          sourceFps: rawCaptureFps,
          peerCount: this.outboundPeers.size
        };

        // Envia telemetria do transmissor direto via DataChannel P2P (0 mensagens no servidor Cloudflare!)
        if (this.activeStreamId && this.outboundPeers.size > 0) {
          const telPayload = {
            type: 'stream_telemetry',
            streamId: this.activeStreamId,
            capturedFps,
            rawCaptureFps,
            pacedFps,
            sentFps,
            targetFps: preset.frameRate,
            streamProfile: this.activeStreamProfile,
            sentBitrateKbps: bitrateKbps,
            codec,
            encoderImplementation,
            powerEfficientEncoder,
            qualityLimitationReason,
            cfrMode: sample.cfrMode
          };
          const serialized = JSON.stringify(telPayload);
          let sentViaP2P = 0;
          for (const dc of this.outboundTelemetryChannels.values()) {
            if (dc && dc.readyState === 'open') {
              try {
                dc.send(serialized);
                sentViaP2P++;
              } catch { /* ignora */ }
            }
          }
          // Fallback via servidor apenas se for servidor local (nunca consome cota Cloudflare workers.dev)
          const isCloudflare = String(this.signaling?.serverUrl || '').includes('workers.dev');
          if (sentViaP2P === 0 && !isCloudflare && this._bcTickCount % 2 === 0) {
            this.signaling.send(telPayload);
          }
        }

        // Persiste no histórico de diagnóstico a cada 2s (mantém JSON enxuto)
        if (this._bcTickCount % 2 === 0) {
          this.diagnostics?.recordBroadcasterSample(sample);
        }
        this._emit('broadcaster-stats', sample);
      } catch {
        // ignora transitório
      }
    }, 1000);
  }

  // ===== MODO ESPECTADOR (STRICT RECVONLY + DECODIFICAÇÃO HW + TELEMETRIA UNIFICADA) =====

  startWatching(broadcasterId, streamId, quality = '1080p60') {
    this.stopWatching(true);
    this.watchingBroadcasterId = broadcasterId;
    this.diagnostics?.recordEvent('info', 'WATCH_STARTED');
    this.watchingStreamId = streamId;
    this.watchingQuality = quality || '1080p60';
    this.activeSlot = 'a';
    this.standbySlot = null;
    this.hotSwapInProgress = false;
    this._degradedConsecutiveSamples = 0;
    this._viewerTickCount = 0;
    this.remoteSenderTelemetry = null;
    this._resetViewerDeltaCounters();

    this.signaling.send({
      type: 'watch_request',
      broadcasterId,
      streamId,
      slot: this.activeSlot
    });

    this._watchRetryCount = 0;
    this._startWatchTimeoutTimer();
    this._resetPreventiveTimer();
  }

  _clearWatchStartTimer() {
    if (this._watchStartTimer) {
      clearTimeout(this._watchStartTimer);
      this._watchStartTimer = null;
    }
  }

  _startWatchTimeoutTimer(timeoutMs = 10000) {
    this._clearWatchStartTimer();
    const generation = this.watchGeneration;
    const broadcasterId = this.watchingBroadcasterId;
    const streamId = this.watchingStreamId;
    if (!broadcasterId) return;

    this._watchStartTimer = setTimeout(() => {
      this._watchStartTimer = null;
      if (this.watchGeneration !== generation || this.watchingBroadcasterId !== broadcasterId) return;
      if (this._watchRetryCount < 1) {
        this._watchRetryCount++;
        this.diagnostics?.recordEvent('warn', 'WATCH_TIMEOUT_RETRY', { attempt: this._watchRetryCount, broadcasterId });
        this.signaling.send({
          type: 'watch_request',
          broadcasterId,
          streamId,
          slot: this.activeSlot
        });
        this._startWatchTimeoutTimer(timeoutMs);
        return;
      }
      this.diagnostics?.recordEvent('error', 'WATCH_TIMEOUT_FAILED', { broadcasterId });
      this.stopWatching(false);
      this._emit('watch-ended', {
        broadcasterId,
        reason: 'BROADCASTER_TIMEOUT',
        message: 'Transmissor nao respondeu ou saiu do ar.'
      });
    }, timeoutMs);
  }

  _clearIceFailedTimers() {
    if (this._iceFailedRetryTimer) {
      clearTimeout(this._iceFailedRetryTimer);
      this._iceFailedRetryTimer = null;
    }
    if (this._iceFailedTimeoutTimer) {
      clearTimeout(this._iceFailedTimeoutTimer);
      this._iceFailedTimeoutTimer = null;
    }
  }

  _startCleanIceReconnect(reason = 'ICE_FAILED') {
    if (!this.watchingBroadcasterId || !this.watchingStreamId) return false;
    this._clearIceFailedTimers();
    this._clearWatchStartTimer();
    clearTimeout(this.hotSwapTimeout);
    this.hotSwapInProgress = false;
    this.standbySlot = null;

    const activeSlot = this.activeSlot;
    const broadcasterId = this.watchingBroadcasterId;
    const streamId = this.watchingStreamId;
    const generation = this.watchGeneration;

    // Fecha e descarta imediatamente a RTCPeerConnection morta e sua fila ICE
    this.pendingInboundIce.delete(activeSlot);
    this._closeInboundSlot(activeSlot, true);

    if (this._iceFailedRetryCount >= this.iceFailedMaxRetries) {
      this.diagnostics?.recordEvent('error', 'ICE_FAILED_EXHAUSTED', {
        broadcasterId,
        streamId,
        reason,
        retries: this._iceFailedRetryCount
      });
      this.stopWatching(false);
      this._emit('watch-ended', {
        broadcasterId,
        reason: 'ICE_FAILED',
        message: 'Conexão perdida após tentativas de reconexão. Tente assistir novamente.'
      });
      return false;
    }

    const attempt = this._iceFailedRetryCount + 1;
    const backoff = this.iceFailedBackoffMs[this._iceFailedRetryCount] ?? 4000;
    this._iceFailedRetryCount = attempt;

    this.diagnostics?.recordEvent('warn', 'ICE_FAILED_CLEAN_RECONNECT', {
      broadcasterId,
      streamId,
      reason,
      attempt,
      backoffMs: backoff
    });
    this._emit('hotswap-status', { state: 'reconnecting', reason, attempt });

    this._iceFailedRetryTimer = setTimeout(() => {
      this._iceFailedRetryTimer = null;
      if (this.watchGeneration !== generation || this.watchingBroadcasterId !== broadcasterId) return;

      this.signaling.send({
        type: 'watch_request',
        broadcasterId,
        streamId,
        slot: this.activeSlot
      });

      this._iceFailedTimeoutTimer = setTimeout(() => {
        this._iceFailedTimeoutTimer = null;
        if (this.watchGeneration !== generation || this.watchingBroadcasterId !== broadcasterId) return;
        const entry = this.inboundSlots.get(this.activeSlot);
        if (!entry || !entry.pc || entry.pc.connectionState !== 'connected') {
          this._startCleanIceReconnect('ICE_RECONNECT_TIMEOUT');
        }
      }, this.iceFailedTimeoutMs);
    }, backoff);

    return true;
  }

  triggerSeamlessHotSwap(reason = 'MANUAL') {
    if (!this.watchingBroadcasterId || !this.watchingStreamId) return false;
    const activePc = this.inboundSlots.get(this.activeSlot)?.pc;
    if (reason === 'ICE_FAILED' || activePc?.connectionState === 'failed' || activePc?.iceConnectionState === 'failed') {
      return this._startCleanIceReconnect(reason);
    }
    if (this.hotSwapInProgress) return false;

    const nextSlot = this.activeSlot === 'a' ? 'b' : 'a';
    this.hotSwapInProgress = true;
    this.standbySlot = nextSlot;
    this.hotSwapReason = reason;
    this.hotSwapStartTs = performance.now();

    this.diagnostics?.recordHotSwapStart(reason);
    this._emit('hotswap-status', { state: 'starting', reason });

    this.signaling.send({
      type: 'watch_request',
      broadcasterId: this.watchingBroadcasterId,
      streamId: this.watchingStreamId,
      slot: nextSlot
    });

    clearTimeout(this.hotSwapTimeout);
    for (const timer of this._disconnectGraceTimers.values()) {
      clearTimeout(timer);
    }
    this._disconnectGraceTimers.clear();
    this.hotSwapTimeout = setTimeout(() => {
      if (this.hotSwapInProgress) {
        this._abortHotSwap('HOTSWAP_TIMEOUT');
      }
    }, this.hotSwapFrameTimeoutMs);

    return true;
  }

  _completeHotSwap(newSlot, newStream) {
    clearTimeout(this.hotSwapTimeout);
    for (const timer of this._disconnectGraceTimers.values()) {
      clearTimeout(timer);
    }
    this._disconnectGraceTimers.clear();
    const oldSlot = this.activeSlot;
    const oldPeer = this.inboundSlots.get(oldSlot)?.pc;
    const generation = this.watchGeneration;
    const durationMs = Math.round(performance.now() - this.hotSwapStartTs);

    this.activeSlot = newSlot;
    this.standbySlot = null;
    this.hotSwapInProgress = false;
    this.lastHotSwapCompletedTs = Date.now();
    this._degradedConsecutiveSamples = 0;
    this._resetViewerDeltaCounters();

    this._emit('remote-stream', {
      broadcasterId: this.watchingBroadcasterId,
      streamId: this.watchingStreamId,
      stream: newStream,
      isHotSwap: true,
      durationMs
    });

    clearTimeout(this.retireTimer);
    this.retireTimer = setTimeout(() => {
      this.retireTimer = null;
      if (this.watchGeneration !== generation || !oldPeer || oldSlot === this.activeSlot ||
          oldSlot === this.standbySlot || this.inboundSlots.get(oldSlot)?.pc !== oldPeer) return;
      this._closeInboundSlot(oldSlot, true);
    }, 350);

    this.diagnostics?.recordHotSwapSuccess(this.hotSwapReason, durationMs);
    this._emit('hotswap-status', { state: 'completed', reason: this.hotSwapReason, durationMs });
  }

  _abortHotSwap(errorMsg) {
    clearTimeout(this.hotSwapTimeout);
    for (const timer of this._disconnectGraceTimers.values()) {
      clearTimeout(timer);
    }
    this._disconnectGraceTimers.clear();
    const failedSlot = this.standbySlot;
    const reason = this.hotSwapReason;
    this.hotSwapInProgress = false;
    this.standbySlot = null;

    if (failedSlot) {
      this._closeInboundSlot(failedSlot, true);
    }
    this.diagnostics?.recordHotSwapFailure(reason, errorMsg);
    this._emit('hotswap-status', { state: 'failed', reason, error: errorMsg });
  }

  async _handleIncomingOffer(broadcasterId, streamId, sdp, slot) {
    // Se já existir uma PC nesse slot, limpa imediatamente a fila ICE antiga para não aplicar candidatos da sessão anterior
    if (this.inboundSlots.has(slot)) {
      this.pendingInboundIce.delete(slot);
    }
    this._closeInboundSlot(slot, false);

    const pc = new RTCPeerConnection({ iceServers: DEFAULT_ICE_SERVERS, iceCandidatePoolSize: 4 });
    const stream = new MediaStream();
    const generation = this.watchGeneration;
    const current = () => generation === this.watchGeneration && this.inboundSlots.get(slot)?.pc === pc;
    const probeController = new AbortController();
    this.inboundSlots.set(slot, { pc, stream, probeController });

    // Recebe telemetria do transmissor direto via P2P DataChannel
    pc.ondatachannel = (event) => {
      const dc = event.channel;
      if (!dc || dc.label !== 'telazero-telemetry') return;
      dc.onmessage = (msgEv) => {
        try {
          const d = JSON.parse(msgEv.data);
          if (d && d.type === 'stream_telemetry') {
            if (this.watchingStreamId && d.streamId && d.streamId !== this.watchingStreamId) return;
            this.remoteSenderTelemetry = { ...d, receivedAt: Date.now() };
          }
        } catch { /* ignora JSON inválido */ }
      };
    };
    let promoted = false;

    const preset = resolveQualityPreset(this.watchingQuality);

    pc.ontrack = (event) => {
      if (!current()) return;
      if (event.receiver) {
        try {
          if ('jitterBufferTarget' in event.receiver) event.receiver.jitterBufferTarget = 50;
          if ('playoutDelayHint' in event.receiver) event.receiver.playoutDelayHint = 0.05;
        } catch {
          // ignora se navegador não expor
        }
      }

      const targetStream = (event.streams && event.streams[0]) ? event.streams[0] : stream;
      if (!event.streams || !event.streams[0]) {
        stream.addTrack(event.track);
      }
      const entry = this.inboundSlots.get(slot);
      if (entry) entry.stream = targetStream;

      if (this.hotSwapInProgress && slot === this.standbySlot) {
        if (event.track.kind === 'video' && !promoted) {
          promoted = true;
          this._waitForReadyVideoFrame(targetStream, pc, this.hotSwapFrameTimeoutMs, probeController.signal).then(() => {
            if (!current()) return;
            if (this.hotSwapInProgress && this.standbySlot === slot) {
              this._completeHotSwap(slot, targetStream);
            }
          }).catch((err) => {
            if (!current()) return;
            if (this.hotSwapInProgress && this.standbySlot === slot) {
              this._abortHotSwap(err?.message || 'HOTSWAP_ABORTED_NO_FRAME');
            }
          });
        }
        return;
      }

      if (slot === this.activeSlot) {
        this._emit('remote-stream', {
          broadcasterId,
          streamId,
          stream: targetStream,
          isHotSwap: false
        });
      }
    };

    pc.onicecandidate = (event) => {
      if (!current()) return;
      if (event.candidate) {
        this.signaling.send({
          type: 'rtc_ice',
          targetUserId: broadcasterId,
          streamId,
          slot,
          candidate: event.candidate
        });
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed') this.diagnostics?.recordEvent('error', 'ICE_FAILED');
    };
    pc.onconnectionstatechange = () => {
      if (!current()) return;
      if (pc.connectionState === 'failed' && pc.iceConnectionState !== 'failed') this.diagnostics?.recordEvent('error', 'ICE_FAILED');
      if (pc.connectionState === 'connected') {
        this._clearIceFailedTimers();
        this._iceFailedRetryCount = 0;
        const timer = this._disconnectGraceTimers.get(slot);
        if (timer) {
          clearTimeout(timer);
          this._disconnectGraceTimers.delete(slot);
        }
        return;
      }

      if (slot !== this.activeSlot) return;

      if (pc.connectionState === 'failed') {
        const timer = this._disconnectGraceTimers.get(slot);
        if (timer) {
          clearTimeout(timer);
          this._disconnectGraceTimers.delete(slot);
        }
        if (this.autoRecoveryEnabled) {
          this._startCleanIceReconnect('ICE_FAILED');
        }
      } else if (pc.connectionState === 'disconnected') {
        if (this._disconnectGraceTimers.has(slot)) return;
        const timer = setTimeout(() => {
          this._disconnectGraceTimers.delete(slot);
          if (pc.connectionState === 'disconnected' && slot === this.activeSlot && this.autoRecoveryEnabled && !this.hotSwapInProgress) {
            this.triggerSeamlessHotSwap('ICE_DISCONNECTED');
          }
        }, 2500);
        this._disconnectGraceTimers.set(slot, timer);
      }
    };

    const boostedRemoteOffer = {
      type: sdp.type,
      sdp: boostVideoSdp(sdp.sdp, preset, this.preferredCodec)
    };
    await pc.setRemoteDescription(new RTCSessionDescription(boostedRemoteOffer));
    if (!current()) return;
    await this._drainPendingIce(pc, this.pendingInboundIce, slot);
    if (!current()) return;

    // Garantia estrita de espectador mudo (recvonly) + prioridade de decodificação HW (H.264)
    for (const transceiver of pc.getTransceivers()) {
      if (transceiver.direction === 'sendrecv') {
        transceiver.direction = 'recvonly';
      }
      if (transceiver.receiver?.track?.kind === 'video' && typeof transceiver.setCodecPreferences === 'function' && RTCRtpReceiver.getCapabilities) {
        try {
          const caps = RTCRtpReceiver.getCapabilities('video');
          if (caps && caps.codecs) {
            transceiver.setCodecPreferences(selectPreferredVideoCodecs(caps.codecs, this.preferredCodec));
          }
        } catch { /* fallback automático */ }
      }
    }

    const rawAnswer = await pc.createAnswer();
    const boostedAnswer = {
      type: rawAnswer.type,
      sdp: boostVideoSdp(rawAnswer.sdp, preset, this.preferredCodec)
    };
    await pc.setLocalDescription(boostedAnswer);
    if (!current()) return;

    this.signaling.send({
      type: 'rtc_answer',
      targetUserId: broadcasterId,
      streamId,
      slot,
      sdp: pc.localDescription
    });

    if (slot === this.activeSlot) {
      this._startStatsPolling();
    }
  }

  _queuePendingIce(queueMap, key, candidate, direction) {
    let queue = queueMap.get(key);
    const isFirst = !queue;
    if (!queue) {
      queue = [];
      queueMap.set(key, queue);
    }
    if (queue.length >= 256) queue.shift();
    queue.push(candidate);
    if (isFirst) {
      this.diagnostics?.recordEvent('info', 'ICE_CANDIDATE_QUEUED', { direction, key });
    }
  }

  async _drainPendingIce(pc, queueMap, key) {
    const queue = queueMap.get(key);
    if (!queue || queue.length === 0) return;
    queueMap.delete(key);
    for (const candidate of queue) {
      try {
        await pc.addIceCandidate(new RTCIceCandidate(candidate));
      } catch (err) {
        this.diagnostics?.recordEvent('warn', 'ICE_CANDIDATE_DRAIN_ERROR', { key, error: err?.message, errorName: err?.name, errorCode: err?.code });
      }
    }
  }

  _waitForReadyVideoFrame(stream, pc = null, timeoutMs = 12000, signal) {
    return new Promise((resolve, reject) => {
      if (pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed')) {
        this.diagnostics?.recordEvent('warn', 'HOTSWAP_ABORTED_NO_FRAME', { reason: `pc_${pc.connectionState}` });
        reject(new Error('HOTSWAP_ABORTED_NO_FRAME'));
        return;
      }

      const probe = document.createElement('video');
      probe.muted = true;
      probe.playsInline = true;
      probe.autoplay = true;
      probe.srcObject = stream;

      let settled = false;
      let frameId;
      const cancel = () => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(new Error('HOTSWAP_CANCELLED'));
      };
      const cleanup = () => {
        clearTimeout(timeoutTimer);
        signal?.removeEventListener('abort', cancel);
        probe.onloadeddata = null;
        if (frameId != null) probe.cancelVideoFrameCallback?.(frameId);
        if (pc && typeof pc.removeEventListener === 'function') {
          pc.removeEventListener('connectionstatechange', onStateChange);
        }
        probe.srcObject = null;
      };

      const succeed = () => {
        if (settled) return;
        if (signal?.aborted) return cancel();
        if (['failed', 'closed'].includes(pc?.connectionState)) return fail('pc_' + pc.connectionState);
        settled = true;
        cleanup();
        resolve();
      };

      const fail = (reason) => {
        if (settled) return;
        settled = true;
        cleanup();
        this.diagnostics?.recordEvent('warn', 'HOTSWAP_ABORTED_NO_FRAME', { reason, timeoutMs });
        reject(new Error('HOTSWAP_ABORTED_NO_FRAME'));
      };

      const onStateChange = () => {
        if (pc && (pc.connectionState === 'failed' || pc.connectionState === 'closed')) {
          fail(`pc_${pc.connectionState}`);
        }
      };

      if (pc && typeof pc.addEventListener === 'function') {
        pc.addEventListener('connectionstatechange', onStateChange);
      }

      const timeoutTimer = setTimeout(() => fail('timeout'), timeoutMs);
      if (signal?.aborted) return cancel();
      signal?.addEventListener('abort', cancel, { once: true });
      probe.onloadeddata = () => {
        if (typeof probe.requestVideoFrameCallback === 'function') {
          frameId = probe.requestVideoFrameCallback(() => succeed());
        } else {
          succeed();
        }
      };
      probe.play().catch(() => {});
    });
  }

  _closeInboundSlot(slot, notifyServer) {
    if (notifyServer) {
      this.pendingInboundIce.delete(slot);
    }
    const graceTimer = this._disconnectGraceTimers.get(slot);
    if (graceTimer) {
      clearTimeout(graceTimer);
      this._disconnectGraceTimers.delete(slot);
    }
    const entry = this.inboundSlots.get(slot);
    if (entry) {
      entry.probeController?.abort();
      try { entry.pc.close(); } catch { /* ignore */ }
      this.inboundSlots.delete(slot);
    }
    if (notifyServer && this.watchingBroadcasterId) {
      this.signaling.send({
        type: 'watch_stop',
        broadcasterId: this.watchingBroadcasterId,
        slot
      });
    }
  }

  stopWatching(notifyServer = true) {
    this.watchGeneration++;
    this._clearWatchStartTimer();
    this._clearIceFailedTimers();
    this._watchRetryCount = 0;
    this._iceFailedRetryCount = 0;
    clearTimeout(this.retireTimer);
    this.retireTimer = null;
    if (this.watchingBroadcasterId) this.diagnostics?.recordEvent('info', 'WATCH_ENDED');
    clearInterval(this.statsInterval);
    this.statsInterval = null;
    clearInterval(this.preventiveTimer);
    this.preventiveTimer = null;
    clearTimeout(this.hotSwapTimeout);
    for (const timer of this._disconnectGraceTimers.values()) {
      clearTimeout(timer);
    }
    this._disconnectGraceTimers.clear();
    this.pendingInboundIce.clear();

    this.hotSwapInProgress = false;
    this.standbySlot = null;
    this._degradedConsecutiveSamples = 0;
    this._viewerTickCount = 0;
    this.remoteSenderTelemetry = null;
    this._resetViewerDeltaCounters();

    if (notifyServer && this.watchingBroadcasterId) {
      this.signaling.send({
        type: 'watch_stop',
        broadcasterId: this.watchingBroadcasterId
      });
    }

    for (const entry of this.inboundSlots.values()) {
      entry.probeController?.abort();
      try { entry.pc.close(); } catch { /* ignore */ }
    }
    this.inboundSlots.clear();

    this.watchingBroadcasterId = null;
    this.watchingStreamId = null;
  }

  _resetPreventiveTimer() {
    clearInterval(this.preventiveTimer);
    this.preventiveTimer = null;
    if (!this.watchingBroadcasterId || this.preventiveRefreshMinutes <= 0) return;

    const intervalMs = this.preventiveRefreshMinutes * 60 * 1000;
    this.preventiveTimer = setInterval(() => {
      if (this.watchingBroadcasterId && !this.hotSwapInProgress) {
        this.triggerSeamlessHotSwap(`PREVENTIVE_${this.preventiveRefreshMinutes}M`);
      }
    }, intervalMs);
  }

  _startStatsPolling() {
    clearInterval(this.statsInterval);
    this._viewerTickCount = 0;

    // Poll a cada 1s para atualizar o painel de telemetria ao vivo sem atraso
    this.statsInterval = setInterval(async () => {
      this._viewerTickCount++;
      const activeEntry = this.inboundSlots.get(this.activeSlot);
      if (!activeEntry || !activeEntry.pc) return;

      try {
        const stats = await activeEntry.pc.getStats();

        // PASSADA 1: coleta tabelas de referência
        const codecs = new Map();
        const localCandidates = new Map();
        const candidatePairs = new Map();
        let selectedPairId = null;
        let inboundVideo = null;

        stats.forEach((report) => {
          if (report.type === 'codec') codecs.set(report.id, report.mimeType);
          else if (report.type === 'local-candidate') localCandidates.set(report.id, report.candidateType || '');
          else if (report.type === 'candidate-pair') candidatePairs.set(report.id, report);
          else if (report.type === 'transport' && report.selectedCandidatePairId) {
            selectedPairId = report.selectedCandidatePairId;
          } else if (report.type === 'inbound-rtp' && report.kind === 'video') {
            inboundVideo = report;
          }
        });

        // PASSADA 2: extrai métricas do receptor + hardware decoder + packetsLost
        let decodedFps = 0;
        let width = 0;
        let height = 0;
        let rttMs = null;
        let bitrateKbps = 0;
        let jitterMs = null;
        let jitterBufferDelayMs = null;
        let framesDropped = 0;
        let framesDroppedDelta = 0;
        let freezeCount = 0;
        let freezeDelta = 0;
        let freezeDurationDeltaMs = 0;
        let packetsLost = 0;
        let packetLossPct = 0;
        let packetsLostDelta = 0;
        let codec = '';
        let decoderImplementation = '';
        let powerEfficientDecoder = null;
        let candidateType = '';

        if (inboundVideo) {
          decodedFps = Math.round(inboundVideo.framesPerSecond || 0);
          width = inboundVideo.frameWidth || 0;
          height = inboundVideo.frameHeight || 0;
          framesDropped = inboundVideo.framesDropped || 0;
          freezeCount = inboundVideo.freezeCount || 0;
          packetsLost = inboundVideo.packetsLost || 0;
          decoderImplementation = inboundVideo.decoderImplementation || '';
          if (typeof inboundVideo.powerEfficientDecoder === 'boolean') {
            powerEfficientDecoder = inboundVideo.powerEfficientDecoder;
          }
          const totalFreezesDuration = inboundVideo.totalFreezesDuration || 0;

          if (inboundVideo.codecId && codecs.has(inboundVideo.codecId)) {
            codec = codecs.get(inboundVideo.codecId).replace('video/', '');
          }
          if (inboundVideo.jitter != null) {
            jitterMs = Math.round(inboundVideo.jitter * 1000);
          }

          if (this._lastStatsTs && inboundVideo.bytesReceived >= this._lastBytes) {
            const dtSec = (inboundVideo.timestamp - this._lastStatsTs) / 1000;
            if (dtSec > 0) {
              bitrateKbps = Math.round(((inboundVideo.bytesReceived - this._lastBytes) * 8) / dtSec / 1000);
            }
          }

          const pRecv = inboundVideo.packetsReceived || 0;
          if (this._lastStatsTs) {
            packetsLostDelta = Math.max(0, packetsLost - this._lastPacketsLost);
            const recvDelta = Math.max(0, pRecv - this._lastPacketsRecv);
            const totalDelta = packetsLostDelta + recvDelta;
            if (totalDelta > 0) {
              packetLossPct = Number(((packetsLostDelta / totalDelta) * 100).toFixed(2));
            }
            framesDroppedDelta = Math.max(0, framesDropped - this._lastFramesDropped);
            freezeDelta = Math.max(0, freezeCount - this._lastFreezeCount);
            freezeDurationDeltaMs = Math.max(0, Math.round((totalFreezesDuration - this._lastTotalFreezesDuration) * 1000));
          }
          this._lastPacketsLost = packetsLost;
          this._lastPacketsRecv = pRecv;
          this._lastFramesDropped = framesDropped;
          this._lastFreezeCount = freezeCount;
          this._lastTotalFreezesDuration = totalFreezesDuration;

          if (inboundVideo.jitterBufferDelay != null && inboundVideo.jitterBufferEmittedCount != null) {
            const jbDelayDelta = inboundVideo.jitterBufferDelay - this._lastJbDelay;
            const jbEmitDelta = inboundVideo.jitterBufferEmittedCount - this._lastJbEmitted;
            if (this._lastStatsTs && jbEmitDelta > 0) {
              jitterBufferDelayMs = Math.round((jbDelayDelta / jbEmitDelta) * 1000);
            }
            this._lastJbDelay = inboundVideo.jitterBufferDelay;
            this._lastJbEmitted = inboundVideo.jitterBufferEmittedCount;
          }

          this._lastBytes = inboundVideo.bytesReceived || 0;
          this._lastStatsTs = inboundVideo.timestamp;
        }

        let activePair = selectedPairId ? candidatePairs.get(selectedPairId) : null;
        if (!activePair) {
          for (const pair of candidatePairs.values()) {
            if (pair.state === 'succeeded' && (pair.nominated || !activePair)) {
              activePair = pair;
            }
          }
        }
        if (activePair) {
          if (activePair.currentRoundTripTime != null) {
            rttMs = Math.round(activePair.currentRoundTripTime * 1000);
          }
          if (activePair.localCandidateId && localCandidates.has(activePair.localCandidateId)) {
            candidateType = localCandidates.get(activePair.localCandidateId);
          }
        }

        const preset = resolveQualityPreset(this.watchingQuality);
        const senderTel = (this.remoteSenderTelemetry && (Date.now() - this.remoteSenderTelemetry.receivedAt < 5000))
          ? this.remoteSenderTelemetry
          : null;

        const sample = {
          connectionState: activeEntry.pc.connectionState,
          iceConnectionState: activeEntry.pc.iceConnectionState,
          fps: decodedFps,
          decodedFps,
          capturedFps: senderTel?.capturedFps ?? null,
          rawCaptureFps: senderTel?.rawCaptureFps ?? null,
          pacedFps: senderTel?.pacedFps ?? null,
          sentFps: senderTel?.sentFps ?? null,
          targetFps: senderTel?.targetFps ?? preset.frameRate,
          encoderImplementation: senderTel?.encoderImplementation || '',
          powerEfficientEncoder: senderTel?.powerEfficientEncoder ?? null,
          decoderImplementation,
          powerEfficientDecoder,
          width,
          height,
          rttMs,
          bitrateKbps,
          jitterMs,
          jitterBufferDelayMs,
          framesDropped,
          framesDroppedDelta,
          freezeCount,
          freezeDelta,
          freezeDurationDeltaMs,
          packetsLost,
          packetLossPct,
          packetsLostDelta,
          codec,
          candidateType
        };

        this._emit('stats', sample);

        // Diagnóstico e auto-recuperação avaliados a cada 2s (evita ruído e mantém janela de 8s = 4 amostras)
        if (this._viewerTickCount % 2 === 0) {
          const evalRes = this.diagnostics
            ? this.diagnostics.recordViewerSample(sample, preset)
            : evaluateViewerDegradation(sample, preset);

          const cooldownPassed = Date.now() - this.lastHotSwapCompletedTs > 45000;
          if (this.autoRecoveryEnabled && !this.hotSwapInProgress && cooldownPassed && evalRes.isDegraded) {
            this._degradedConsecutiveSamples++;
            if (this._degradedConsecutiveSamples >= 4) {
              this._degradedConsecutiveSamples = 0;
              this.triggerSeamlessHotSwap(evalRes.reason || 'AUTO_RECOVERY');
            }
          } else {
            this._degradedConsecutiveSamples = 0;
          }
        }
      } catch {
        // ignora erro transitório
      }
    }, 1000);
  }

  _emit(name, detail) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }
}

export { QUALITY_PRESETS };

// Mesmo orçamento na oferta e nas trocas ao vivo. Não forçar prioridade de rede.
export async function configureVideoSender(sender, preset, profile, source = sender.track) {
  const params = sender.getParameters();
  if (!params.encodings?.length) params.encodings = [{}];
  const { width, height } = source?.getSettings?.() ?? {};
  const scale = Math.max(1, (width || 0) / preset.width, (height || 0) / preset.height);
  for (const encoding of params.encodings) {
    encoding.maxBitrate = preset.maxBitrateBps;
    encoding.maxFramerate = computeSenderMaxFramerate(preset.frameRate);
    encoding.scaleResolutionDownBy = scale;
  }
  const ultrawide = height > 0 && width > 2 * height;
  params.degradationPreference = ultrawide && profile.id === 'gaming'
    ? 'balanced' : profile.degradationPreference;
  await sender.setParameters(params);
}
