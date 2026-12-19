import test from 'node:test';
import assert from 'node:assert/strict';
import {
  boostVideoSdp,
  buildQualityKey,
  parseQualityKey,
  prioritizeVideoCodecInSdp,
  resolveQualityPreset,
  resolveStreamProfile,
  selectPreferredVideoCodecs,
  QUALITY_PRESETS
} from '../renderer/js/sdpUtils.js';
import { computeCaptureFpsConstraints, computeSenderMaxFramerate } from '../renderer/js/sdpUtils.js';

const SAMPLE_SDP = [
  'v=0',
  'o=- 123 2 IN IP4 127.0.0.1',
  's=-',
  't=0 0',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111',
  'c=IN IP4 0.0.0.0',
  'a=rtpmap:111 opus/48000/2',
  'a=fmtp:111 minptime=10;useinbandfec=1',
  'm=video 9 UDP/TLS/RTP/SAVPF 96 97 98 99 102 103',
  'c=IN IP4 0.0.0.0',
  'a=rtpmap:96 VP8/90000',
  'a=rtpmap:97 rtx/90000',
  'a=fmtp:97 apt=96',
  'a=rtpmap:98 AV1/90000',
  'a=rtpmap:99 rtx/90000',
  'a=fmtp:99 apt=98',
  'a=rtpmap:102 H264/90000',
  'a=fmtp:102 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=640032',
  'a=rtpmap:103 rtx/90000',
  'a=fmtp:103 apt=102',
  ''
].join('\r\n');

test('boostVideoSdp aplica 8 Mbps gamer (1080p60) e prioriza H.264 GPU na linha m=video sem alterar áudio Opus', () => {
  const out = boostVideoSdp(SAMPLE_SDP, QUALITY_PRESETS['1080p60'], 'h264');
  assert.match(out, /m=video 9 UDP\/TLS\/RTP\/SAVPF 102 103 96 97/);
  assert.match(out, /b=AS:8000/);
  assert.match(out, /a=fmtp:102 .*x-google-min-bitrate=3200;x-google-start-bitrate=6000;x-google-max-bitrate=8000/);
  assert.match(out, /a=fmtp:111 minptime=10;useinbandfec=1\r\n/);
  assert.doesNotMatch(out, /a=fmtp:111 .*x-google-start-bitrate/);
});

test('SDP ignora preferência legada e remove AV1, feedback e RTX associado', () => {
  const out = prioritizeVideoCodecInSdp(SAMPLE_SDP.replace('a=rtpmap:99', 'a=rtcp-fb:98 nack\r\na=rtpmap:99'), 'av1');
  assert.match(out, /m=video 9 UDP\/TLS\/RTP\/SAVPF 102 103 96 97\r\n/);
  assert.doesNotMatch(out, /av1|:(98|99)\s|apt=98/i);
});

test('selectPreferredVideoCodecs prioriza H.264 GPU sobre VP8/VP9 preservando RTX', () => {
  const codecs = [
    { mimeType: 'video/VP8' },
    { mimeType: 'video/rtx' },
    { mimeType: 'video/VP9' },
    { mimeType: 'video/AV1' },
    { mimeType: 'video/H264', sdpFmtpLine: 'packetization-mode=1;profile-level-id=640032' }
  ];
  const sorted = selectPreferredVideoCodecs(codecs, 'h264');
  assert.equal(sorted[0].mimeType, 'video/H264');
  assert.deepEqual(sorted.map(c => c.mimeType), ['video/H264', 'video/VP8', 'video/rtx', 'video/VP9']);
  assert.deepEqual(selectPreferredVideoCodecs(codecs, 'av1'), sorted);
  assert.equal(selectPreferredVideoCodecs(codecs, 'vp9')[0].mimeType, 'video/VP9');
  const fallback = codecs.slice(0, 4);
  assert.deepEqual(selectPreferredVideoCodecs(fallback), fallback.slice(0, 3));
  assert.deepEqual(selectPreferredVideoCodecs([{ mimeType: 'video/AV1' }]), []);
});

test('Matriz Resolução × FPS (Opção A) suporta 15, 30 e 60 FPS e migra 120 legado para 60 FPS', () => {
  assert.equal(buildQualityKey('1080p', 60), '1080p60');
  assert.equal(buildQualityKey('1080p', 30), '1080p30');
  assert.equal(buildQualityKey('1440p', 60), '1440p60');
  assert.equal(buildQualityKey('1080p', 120), '1080p60');
  assert.deepEqual(parseQualityKey('1080p120'), { resolution: '1080p', fps: 60 });
  assert.deepEqual(parseQualityKey('1080p30'), { resolution: '1080p', fps: 30 });
  assert.deepEqual(parseQualityKey('2160p60'), { resolution: '2160p', fps: 60 });

  assert.equal(resolveQualityPreset('1080p30').maxBitrateBps, 7_000_000);
  assert.equal(resolveQualityPreset('1080p60').maxBitrateBps, 8_000_000);
  assert.equal(resolveQualityPreset('1440p60').maxBitrateBps, 10_000_000);
  assert.equal(resolveQualityPreset('2160p60').maxBitrateBps, 12_000_000);
});

test('Perfis de Transmissão (Jogo / Híbrido / Texto) aplicam contentHint, degradationPreference e ajuste de bitrate', () => {
  const gaming = resolveStreamProfile('gaming');
  const hybrid = resolveStreamProfile('hybrid');
  const text = resolveStreamProfile('text');

  assert.equal(gaming.contentHint, 'motion');
  assert.equal(gaming.degradationPreference, 'maintain-framerate');
  assert.equal(hybrid.contentHint, 'motion');
  assert.equal(hybrid.degradationPreference, 'maintain-resolution');
  assert.equal(text.contentHint, 'detail');
  assert.equal(text.degradationPreference, 'maintain-resolution');

  const pGaming = resolveQualityPreset('1080p60', null, 'gaming');
  const pText = resolveQualityPreset('1080p60', null, 'text');
  assert.equal(pGaming.maxBitrateBps, 8_000_000);
  assert.equal(pText.maxBitrateBps, 6_800_000);
});

test('computeCaptureFpsConstraints e computeSenderMaxFramerate separam oversampling CFR e limite de envio', () => {
  const cap60 = computeCaptureFpsConstraints(60);
  assert.equal(cap60.min, 60);
  assert.equal(cap60.boostMin, 120, '60 FPS precisa oversampling >= 120 Hz no WGC para cravar 59–60 FPS sem batimento');
  assert.ok(cap60.ideal >= 120, '60 FPS precisa ideal >= 120 Hz para pegar quadros sem batimento (teto 120 Hz)');
  assert.ok(cap60.max <= 120);

  const cap30 = computeCaptureFpsConstraints(30);
  assert.equal(cap30.min, 30);
  assert.equal(cap30.boostMin, 60, '30 FPS precisa oversampling 2x (60 Hz) para cravar 29–30 FPS');
  assert.ok(cap30.ideal >= 60);

  assert.equal(computeSenderMaxFramerate(60), 60);
  assert.equal(computeSenderMaxFramerate(30), 30);
  assert.equal(computeSenderMaxFramerate(15), 15);
});

test('sem H.264, o SDP mantém a ordem original de VP8 e VP9 e seus pares RTX', () => {
  const input = SAMPLE_SDP.replace('H264/90000', 'VP9/90000');
  const out = boostVideoSdp(input);
  assert.match(out, /SAVPF 96 97 102 103\r\n/);
  assert.doesNotMatch(out, /av1|h264/i);
});

test('SDP exclusivamente AV1 não produz oferta de vídeo incompatível', () => {
  const only = 'v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 98\r\na=rtpmap:98 AV1/90000\r\n';
  assert.throws(() => prioritizeVideoCodecInSdp(only), /Nenhum codec/);
});
