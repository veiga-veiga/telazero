import { SignalingClient } from './signalingClient.js';
import { WebRTCManager } from './webrtcManager.js';
import { DiagnosticsManager } from './diagnostics.js';

const params = new URLSearchParams(window.location.search);
const serverUrl = params.get('serverUrl') || 'ws://127.0.0.1:8787';
const userId = params.get('userId') || '';
const sessionToken = params.get('sessionToken') || '';
const broadcasterId = params.get('broadcasterId') || '';
const broadcasterName = params.get('broadcasterName') || 'Amigo';
const streamId = params.get('streamId') || '';
const quality = params.get('quality') || '1080p60';
const mode = params.get('mode') || 'public';

const popoutWrap = document.getElementById('popoutWrap');
const popoutVideo = document.getElementById('popoutVideo');
const popoutMsg = document.getElementById('popoutMsg');
const popoutMsgTitle = document.getElementById('popoutMsgTitle');
const popoutMsgSub = document.getElementById('popoutMsgSub');
const popoutTitle = document.getElementById('popoutTitle');
const popoutLiveBadge = document.getElementById('popoutLiveBadge');
const popoutStats = document.getElementById('popoutStats');
const btnPin = document.getElementById('btnPin');
const btnPopClose = document.getElementById('btnPopClose');
const btnPopHotSwap = document.getElementById('btnPopHotSwap');
const btnPopMute = document.getElementById('btnPopMute');
const popVolume = document.getElementById('popVolume');
const btnPopFull = document.getElementById('btnPopFull');

popoutTitle.textContent = broadcasterName;
if (mode === 'private') {
  popoutLiveBadge.classList.add('private');
  popoutLiveBadge.textContent = '🔒 PRIVADO';
}

const diagnostics = new DiagnosticsManager();
const signaling = new SignalingClient();
const rtc = new WebRTCManager(signaling, diagnostics);

signaling.addEventListener('popout_registered', () => {
  rtc.startWatching(broadcasterId, streamId, quality);
});

signaling.addEventListener('error', (e) => {
  popoutMsg.classList.remove('hidden');
  popoutMsgTitle.textContent = 'Erro de conexão';
  popoutMsgSub.textContent = e.detail.message || 'Não foi possível autenticar a janela destacável.';
});

rtc.addEventListener('remote-stream', (e) => {
  popoutVideo.srcObject = e.detail.stream;
  popoutVideo.volume = Number(popVolume.value);
  popoutMsg.classList.add('hidden');
  popoutWrap.classList.remove('connecting');
});

rtc.addEventListener('stats', (e) => {
  const d = e.detail;
  const res = d.width && d.height ? `${d.width}x${d.height}` : '--';
  const cap = d.capturedFps != null ? d.capturedFps : '--';
  const sent = d.sentFps != null ? d.sentFps : '--';
  const dec = d.decodedFps ?? d.fps ?? 0;
  const mbps = (d.bitrateKbps / 1000).toFixed(1);
  popoutStats.textContent = `${res} • Cap:${cap} Env:${sent} Dec:${dec}fps • ${mbps}Mbps • Loss:${d.packetsLost ?? 0}`;
});

rtc.addEventListener('watch-ended', (e) => {
  popoutVideo.srcObject = null;
  popoutMsg.classList.remove('hidden');
  popoutWrap.classList.add('connecting');
  popoutMsgTitle.textContent = e.detail.reason === 'ACCESS_REVOKED'
    ? 'Acesso privado encerrado'
    : 'Transmissão encerrada';
  popoutMsgSub.textContent = `${broadcasterName} parou de compartilhar ou alterou as permissões.`;
});

btnPopHotSwap.addEventListener('click', () => {
  rtc.triggerSeamlessHotSwap('MANUAL_POPOUT');
});

let pinned = false;
btnPin.addEventListener('click', async () => {
  pinned = await window.ninjaAPI.toggleAlwaysOnTop(!pinned);
  btnPin.style.background = pinned ? 'rgba(99, 102, 241, 0.45)' : '';
  btnPin.title = pinned ? 'Desafixar do topo' : 'Fixar sobre outros apps';
});

btnPopClose.addEventListener('click', () => {
  rtc.stopWatching(true);
  signaling.disconnect();
  window.ninjaAPI.closeWindow();
});

btnPopMute.addEventListener('click', () => {
  popoutVideo.muted = !popoutVideo.muted;
  btnPopMute.textContent = popoutVideo.muted ? '🔇' : '🔊';
});

popVolume.addEventListener('input', () => {
  popoutVideo.volume = Number(popVolume.value);
  if (popoutVideo.volume > 0 && popoutVideo.muted) {
    popoutVideo.muted = false;
    btnPopMute.textContent = '🔊';
  }
});

let popNativeFullscreen = false;
const syncPopFullscreenUi = () => {
  const active = Boolean(document.fullscreenElement) || popNativeFullscreen;
  btnPopFull.textContent = active ? '✕' : '⛶';
  btnPopFull.title = active ? 'Sair da tela cheia (ESC)' : 'Tela cheia';
};

const togglePopFullscreen = async () => {
  if (document.fullscreenElement || popNativeFullscreen) {
    if (document.fullscreenElement) {
      await document.exitFullscreen().catch(() => {});
    }
    if (popNativeFullscreen) {
      popNativeFullscreen = false;
      await window.ninjaAPI.toggleFullscreenWindow?.(false).catch(() => {});
    }
    syncPopFullscreenUi();
    return;
  }

  try {
    await document.documentElement.requestFullscreen();
    syncPopFullscreenUi();
  } catch {
    popNativeFullscreen = Boolean(await window.ninjaAPI.toggleFullscreenWindow?.(true).catch(() => false));
    syncPopFullscreenUi();
  }
};

btnPopFull.addEventListener('click', togglePopFullscreen);
popoutVideo.addEventListener('dblclick', togglePopFullscreen);
document.addEventListener('fullscreenchange', syncPopFullscreenUi);
document.addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && popNativeFullscreen) {
    togglePopFullscreen();
  }
});

window.addEventListener('beforeunload', () => {
  rtc.stopWatching(true);
  signaling.disconnect();
});

signaling.connectPopout(serverUrl, {
  userId,
  sessionToken,
  popoutId: `pop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`
});
