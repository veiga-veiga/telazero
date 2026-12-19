/**
 * Utilitários puros de otimização WebRTC SDP — telazero v3 Definitiva:
 * - Matriz consolidada 720p / 1080p / 1440p / 2160p (4K) × 15 / 30 / 60 FPS (Opção A)
 * - 3 Perfis de Uso (troca instantânea antes ou ao vivo):
 *     • gaming  (🎮 Jogo):     contentHint='motion', degradationPreference='maintain-framerate'
 *     • hybrid  (⚖️ Híbrido):  contentHint='motion', degradationPreference='maintain-resolution'
 *     • text    (📄 Texto/PC): contentHint='detail', degradationPreference='maintain-resolution'
 * - Bitrates gamers calibrados para GPU H.264 NVENC (ex.: 8 Mbps em 1080p60, 7 Mbps em 1080p30, 10 Mbps em 1440p60)
 * - Priorização dupla de codecs GPU (setCodecPreferences + reordenação direta da linha m=video no SDP)
 * - SDP Bitrate Boost (`x-google-min/start/max-bitrate` + `b=AS:`) exclusivamente na seção `m=video`.
 */

export const RESOLUTION_MAP = Object.freeze({
  '720p': { width: 1280, height: 720, label: '720p HD' },
  '1080p': { width: 1920, height: 1080, label: '1080p Full HD' },
  '1440p': { width: 2560, height: 1440, label: '1440p QHD' },
  '2160p': { width: 3840, height: 2160, label: '4K UHD (2160p)' }
});

export const SUPPORTED_FPS = Object.freeze([15, 30, 60]);

export const STREAM_PROFILES = Object.freeze({
  gaming: {
    id: 'gaming',
    label: '🎮 Jogo',
    shortLabel: '🎮 Jogo',
    contentHint: 'motion',
    degradationPreference: 'maintain-framerate',
    bitrateMultiplier: 1.0,
    description: 'Prioriza 60 FPS constantes em jogos e vídeos sem quedas de cadência.'
  },
  hybrid: {
    id: 'hybrid',
    label: '⚖️ Híbrido',
    shortLabel: '⚖️ Híbrido',
    contentHint: 'motion',
    degradationPreference: 'maintain-resolution',
    bitrateMultiplier: 1.0,
    description: 'Mantém resolução nítida e fluidez ao alternar entre jogos e desktop.'
  },
  text: {
    id: 'text',
    label: '📄 Texto / PC',
    shortLabel: '📄 Texto',
    contentHint: 'detail',
    degradationPreference: 'maintain-resolution',
    bitrateMultiplier: 0.85,
    description: 'Máxima nitidez para textos pequenos, código e configurações do Windows.'
  }
});

export function resolveStreamProfile(profileId = 'gaming') {
  return STREAM_PROFILES[profileId] || STREAM_PROFILES.gaming;
}

export const QUALITY_PRESETS = Object.freeze({
  '720p15': {
    resolution: '720p', width: 1280, height: 720, frameRate: 15,
    minBitrateKbps: 1000, startBitrateKbps: 1800, maxBitrateKbps: 3000, maxBitrateBps: 3_000_000
  },
  '720p30': {
    resolution: '720p', width: 1280, height: 720, frameRate: 30,
    minBitrateKbps: 1800, startBitrateKbps: 3200, maxBitrateKbps: 4800, maxBitrateBps: 4_800_000
  },
  '720p60': {
    resolution: '720p', width: 1280, height: 720, frameRate: 60,
    minBitrateKbps: 3200, startBitrateKbps: 5000, maxBitrateKbps: 6500, maxBitrateBps: 6_500_000
  },
  '1080p15': {
    resolution: '1080p', width: 1920, height: 1080, frameRate: 15,
    minBitrateKbps: 1500, startBitrateKbps: 2600, maxBitrateKbps: 3800, maxBitrateBps: 3_800_000
  },
  '1080p30': {
    resolution: '1080p', width: 1920, height: 1080, frameRate: 30,
    minBitrateKbps: 3200, startBitrateKbps: 5200, maxBitrateKbps: 7000, maxBitrateBps: 7_000_000
  },
  '1080p60': {
    resolution: '1080p', width: 1920, height: 1080, frameRate: 60,
    minBitrateKbps: 3200, startBitrateKbps: 6000, maxBitrateKbps: 8000, maxBitrateBps: 8_000_000
  },
  '1440p15': {
    resolution: '1440p', width: 2560, height: 1440, frameRate: 15,
    minBitrateKbps: 2000, startBitrateKbps: 3500, maxBitrateKbps: 4750, maxBitrateBps: 4_750_000
  },
  '1440p30': {
    resolution: '1440p', width: 2560, height: 1440, frameRate: 30,
    minBitrateKbps: 3500, startBitrateKbps: 6000, maxBitrateKbps: 9000, maxBitrateBps: 9_000_000
  },
  '1440p60': {
    resolution: '1440p', width: 2560, height: 1440, frameRate: 60,
    minBitrateKbps: 4000, startBitrateKbps: 7500, maxBitrateKbps: 10000, maxBitrateBps: 10_000_000
  },
  '2160p15': {
    resolution: '2160p', width: 3840, height: 2160, frameRate: 15,
    minBitrateKbps: 2500, startBitrateKbps: 4000, maxBitrateKbps: 5700, maxBitrateBps: 5_700_000
  },
  '2160p30': {
    resolution: '2160p', width: 3840, height: 2160, frameRate: 30,
    minBitrateKbps: 4000, startBitrateKbps: 7500, maxBitrateKbps: 11000, maxBitrateBps: 11_000_000
  },
  '2160p60': {
    resolution: '2160p', width: 3840, height: 2160, frameRate: 60,
    minBitrateKbps: 5000, startBitrateKbps: 9000, maxBitrateKbps: 12000, maxBitrateBps: 12_000_000
  }
});

export function buildQualityKey(resolution = '1080p', fps = 60) {
  const safeRes = RESOLUTION_MAP[resolution] ? resolution : '1080p';
  const numFps = Number(fps);
  const safeFps = SUPPORTED_FPS.includes(numFps) ? numFps : 60;
  return `${safeRes}${safeFps}`;
}

export function parseQualityKey(qualityKey = '1080p60') {
  const m = String(qualityKey || '').match(/^(720p|1080p|1440p|2160p)(15|30|60|120)$/);
  if (!m) return { resolution: '1080p', fps: 60 };
  const parsedFps = Number(m[2]);
  return { resolution: m[1], fps: parsedFps >= 60 ? 60 : parsedFps };
}

export function resolveQualityPreset(qualityKey = '1080p60', overrideFps = null, profileId = 'gaming') {
  let base;
  if (overrideFps != null) {
    const parsed = parseQualityKey(qualityKey);
    const key = buildQualityKey(parsed.resolution, overrideFps);
    base = QUALITY_PRESETS[key] || QUALITY_PRESETS['1080p60'];
  } else {
    base = QUALITY_PRESETS[qualityKey] || QUALITY_PRESETS['1080p60'];
  }

  const profile = resolveStreamProfile(profileId);
  const mult = profile.bitrateMultiplier || 1.0;
  if (mult === 1.0) return base;

  const minBitrateKbps = Math.round(base.minBitrateKbps * mult);
  const startBitrateKbps = Math.round(base.startBitrateKbps * mult);
  const textLimit = base.resolution === '2160p' && profile.id === 'text' ? 10000 : Infinity;
  const maxBitrateKbps = Math.min(textLimit, Math.round(base.maxBitrateKbps * mult));
  return {
    ...base,
    minBitrateKbps,
    startBitrateKbps,
    maxBitrateKbps,
    maxBitrateBps: maxBitrateKbps * 1000
  };
}

export function normalizeVideoCodec(value) {
  return value === 'vp9' ? 'vp9' : 'h264';
}

// A ordem original do navegador é mantida para as alternativas.
const videoFormats = new Set(['H264', 'VP8', 'VP9', 'H265', 'HEVC']);
const repairFormats = new Set(['RTX', 'RED', 'ULPFEC', 'FLEXFEC-03']);
function codecPriority(value) {
  return normalizeVideoCodec(value) === 'vp9' ? ['VP9', 'H264'] : ['H264'];
}

/**
 * Reordena payload types na linha `m=video` do SDP para priorizar codec GPU (H.264 por padrão),
 * mantendo seus respectivos payload types RTX pareados e evitando fallback prematuro para CPU.
 */
export function prioritizeVideoCodecInSdp(sdp, preference = 'h264') {
  if (typeof sdp !== 'string' || !sdp.includes('m=video')) return sdp;

  const lineSep = sdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = sdp.split(lineSep);
  const videoStart = lines.findIndex((l) => l.startsWith('m=video '));
  if (videoStart === -1) return sdp;

  let videoEnd = lines.length;
  for (let i = videoStart + 1; i < lines.length; i++) {
    if (lines[i].startsWith('m=')) {
      videoEnd = i;
      break;
    }
  }

  const videoLines = lines.slice(videoStart, videoEnd);
  const mParts = videoLines[0].trim().split(/\s+/);
  if (mParts.length < 4) return sdp;

  const header = mParts.slice(0, 3);
  const pts = mParts.slice(3);

  const ptToCodec = new Map();
  const rtxAptToPt = new Map();
  const ptToFmtp = new Map();

  for (const line of videoLines) {
    const rtp = line.match(/^a=rtpmap:(\d+)\s+([A-Za-z0-9_-]+)\//);
    if (rtp) ptToCodec.set(rtp[1], rtp[2].toUpperCase());

    const fmtp = line.match(/^a=fmtp:(\d+)\s+(.*)$/);
    if (fmtp) {
      ptToFmtp.set(fmtp[1], fmtp[2]);
      const aptMatch = fmtp[2].match(/apt=(\d+)/);
      if (aptMatch) rtxAptToPt.set(aptMatch[1], fmtp[1]);
    }
  }

  const priority = codecPriority(preference);
  const allowed = new Set(pts.filter(pt => videoFormats.has(ptToCodec.get(pt))));
  // Sem formato de vídeo compatível, não produzir uma linha m= vazia.
  if (!allowed.size) {
    if (!ptToCodec.size || header[1] === '0') return sdp;
    throw new Error('Nenhum codec de vídeo compatível na negociação.');
  }
  for (const pt of pts) {
    const format = ptToCodec.get(pt);
    if (repairFormats.has(format) && format !== 'RTX') allowed.add(pt);
  }
  for (const [base, rtx] of rtxAptToPt) {
    if (allowed.has(base)) allowed.add(rtx);
  }

  const ordered = [];
  const added = new Set();

  for (const codecName of priority) {
    const matchingPts = pts.filter((pt) => ptToCodec.get(pt) === codecName);
    // Para H.264 prioriza packetization-mode=1 e profile High (6400xx) / Main (4d00xx)
    matchingPts.sort((a, b) => {
      const fa = ptToFmtp.get(a) || '';
      const fb = ptToFmtp.get(b) || '';
      const scoreFmtp = (f) =>
        (f.includes('packetization-mode=1') ? -2 : 0) +
        (f.includes('profile-level-id=6400') ? -1 : 0);
      return scoreFmtp(fa) - scoreFmtp(fb);
    });

    for (const pt of matchingPts) {
      if (!added.has(pt)) {
        ordered.push(pt);
        added.add(pt);
      }
      const rtxPt = rtxAptToPt.get(pt);
      if (rtxPt && pts.includes(rtxPt) && !added.has(rtxPt)) {
        ordered.push(rtxPt);
        added.add(rtxPt);
      }
    }
  }

  for (const pt of pts) {
    if (allowed.has(pt) && !added.has(pt)) {
      ordered.push(pt);
      added.add(pt);
    }
  }

  lines[videoStart] = [...header, ...ordered].join(' ');
  return lines.filter((line, index) => {
    if (index <= videoStart || index >= videoEnd) return true;
    const attr = line.match(/^a=(?:rtpmap|fmtp|rtcp-fb):(\d+)\s/);
    return !attr || allowed.has(attr[1]);
  }).join(lineSep);
}

/**
 * Injeta parâmetros de bitrate inicial/mínimo/máximo exclusivamente na seção `m=video` do SDP
 * e prioriza o codec escolhido.
 */
export function boostVideoSdp(sdp, preset = QUALITY_PRESETS['1080p60'], preferredCodec = 'h264') {
  if (typeof sdp !== 'string' || !sdp.includes('m=video')) return sdp;

  const workingSdp = prioritizeVideoCodecInSdp(sdp, preferredCodec);

  const minKbps = preset.minBitrateKbps || 3200;
  const startKbps = preset.startBitrateKbps || 6000;
  const maxKbps = preset.maxBitrateKbps || 8000;

  const lineSep = workingSdp.includes('\r\n') ? '\r\n' : '\n';
  const lines = workingSdp.split(lineSep);

  const videoStart = lines.findIndex((l) => l.startsWith('m=video '));
  if (videoStart === -1) return workingSdp;

  let videoEnd = lines.length;
  for (let i = videoStart + 1; i < lines.length; i++) {
    if (lines[i].startsWith('m=')) {
      videoEnd = i;
      break;
    }
  }

  const videoLines = lines.slice(videoStart, videoEnd);

  const videoCodecPts = new Set();
  for (const line of videoLines) {
    const m = line.match(/^a=rtpmap:(\d+)\s+([A-Za-z0-9_-]+)\//);
    if (!m) continue;
    const pt = m[1];
    const codec = m[2].toUpperCase();
    if (['H264', 'VP9', 'VP8'].includes(codec)) {
      videoCodecPts.add(pt);
    }
  }

  const fmtpToken = `x-google-min-bitrate=${minKbps};x-google-start-bitrate=${startKbps};x-google-max-bitrate=${maxKbps}`;
  const seenFmtpPts = new Set();
  const updatedVideoLines = [];
  let hasBAs = false;

  for (const line of videoLines) {
    if (line.startsWith('b=AS:')) {
      updatedVideoLines.push(`b=AS:${maxKbps}`);
      hasBAs = true;
      continue;
    }

    const fmtpMatch = line.match(/^a=fmtp:(\d+)\s+(.*)$/);
    if (fmtpMatch && videoCodecPts.has(fmtpMatch[1])) {
      const pt = fmtpMatch[1];
      seenFmtpPts.add(pt);
      const cleaned = fmtpMatch[2]
        .replace(/;?x-google-(min|start|max)-bitrate=\d+/g, '')
        .replace(/^;|;$/g, '');
      const joined = cleaned ? `${cleaned};${fmtpToken}` : fmtpToken;
      updatedVideoLines.push(`a=fmtp:${pt} ${joined}`);
      continue;
    }

    updatedVideoLines.push(line);
  }

  if (!hasBAs) {
    const cIndex = updatedVideoLines.findIndex((l) => l.startsWith('c=IN '));
    const insertAt = cIndex >= 0 ? cIndex + 1 : 1;
    updatedVideoLines.splice(insertAt, 0, `b=AS:${maxKbps}`);
  }

  for (const pt of videoCodecPts) {
    if (!seenFmtpPts.has(pt)) {
      const rtpIdx = updatedVideoLines.findIndex((l) => l.startsWith(`a=rtpmap:${pt} `));
      if (rtpIdx >= 0) {
        updatedVideoLines.splice(rtpIdx + 1, 0, `a=fmtp:${pt} ${fmtpToken}`);
      }
    }
  }

  const finalLines = [
    ...lines.slice(0, videoStart),
    ...updatedVideoLines,
    ...lines.slice(videoEnd)
  ];

  return finalLines.join(lineSep);
}

/**
 * Ordena codecs retornados por RTCRtpSender/RTCRtpReceiver.getCapabilities('video').codecs
 * priorizando H.264 com aceleração por GPU e preservando RTX/RED/ULPFEC.
 */
export function selectPreferredVideoCodecs(codecs, preference = 'h264') {
  if (!Array.isArray(codecs) || codecs.length === 0) return [];

  const priority = codecPriority(preference);
  const format = c => (c.mimeType || '').toUpperCase().replace(/^VIDEO\//, '');
  const compatible = codecs.filter(c => videoFormats.has(format(c)) || repairFormats.has(format(c)));
  if (!compatible.some(c => videoFormats.has(format(c)))) return [];

  const score = (c) => {
    const name = format(c);
    const idx = priority.indexOf(name);
    if (idx < 0) return priority.length;
    if (name !== 'H264') return idx;
    const fmtp = (c.sdpFmtpLine || '').toLowerCase();
    return idx - (fmtp.includes('packetization-mode=1') ? 0.25 : 0)
      - (fmtp.includes('profile-level-id=6400') ? 0.1 : 0);
  };
  return compatible.sort((a, b) => score(a) - score(b));
}

/**
 * Calcula constraints de captura com folga para monitores de alta taxa (144/165/200/240 Hz).
 * Em um monitor 200 Hz (VSync a cada 5,0 ms), max: 60 rejeita 3 VSyncs (66,7 FPS) e derruba
 * a captura para 4 VSyncs (50 FPS); max: 120 derruba para 2 VSyncs (100 FPS).
 * Dar folga na captura permite que o WebRTC entregue ~60 e ~120 FPS reais.
 */
/**
 * Oversampling Nyquist (>= 2x) para captura WGC no Windows 10/11:
 * Em vídeos/jogos de 60 FPS (16,7 ms), capturar a 75 Hz causa batimento de fase (~20% de perda -> 45 FPS).
 * Capturar internamente a 120–144 Hz (~6,9 ms) pega 100% dos quadros de 60 FPS (59–60 FPS cravados, 0 freezes),
 * com fallback automático para min: 60 em monitores de 60 Hz.
 */
export function computeCaptureFpsConstraints(targetFps) {
  const safe = Math.max(15, Math.min(60, Math.round(Number(targetFps) || 60)));
  const maxCap = Math.min(120, Math.max(60, safe * 2));
  if (safe >= 55) {
    return {
      min: 60,
      boostMin: 120, // Oversampling 2x leve em monitores >= 120 Hz (teto 120 Hz para aliviar CPU em 4K)
      ideal: 120,
      max: maxCap
    };
  }
  if (safe >= 25) {
    return {
      min: 30,
      boostMin: 60, // Oversampling 2x para cravar 29–30 FPS reais
      ideal: 60,
      max: maxCap
    };
  }
  return {
    min: 15,
    boostMin: 30,
    ideal: 30,
    max: maxCap
  };
}

// A folga de captura do CFR nunca deve chegar ao encoder.
export function computeSenderMaxFramerate(targetFps) {
  return Math.max(15, Math.min(60, Math.round(Number(targetFps) || 60)));
}
