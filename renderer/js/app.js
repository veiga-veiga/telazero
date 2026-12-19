import { SignalingClient } from './signalingClient.js';
import { WebRTCManager } from './webrtcManager.js';
import { DiagnosticsManager } from './diagnostics.js';
import { normalizeVideoCodec, buildQualityKey, parseQualityKey, resolveQualityPreset, resolveStreamProfile } from './sdpUtils.js';

import { createPip } from './pip.js';

const diagnostics = new DiagnosticsManager();
const signaling = new SignalingClient();
const rtc = new WebRTCManager(signaling, diagnostics);

const state = {
  profile: null,
  friends: new Map(),
  watchingFriendId: null,
  ownStream: null,
  screenSources: [],
  windowSources: [],
  activeSourceTab: 'screens', // 'screens' | 'windows'
  selectedSourceId: null,
  selectedSourceName: '',
  modalStreamMode: 'public',
  modalSelectedFriendIds: new Set(),
  liveEditMode: 'public',
  liveEditAllowedIds: new Set(),
  runningApps: { callApps: [], otherApps: [] },
  audioHelperInfo: { available: false },
  micLocked: true,
  micEnabled: false,
  systemAudioEnabled: true,
  selectedFps: 60,
  selectedProfile: 'gaming',
  activeCaptureEngine: 'wgc-v45',
  cfrEnabled: false,
  telemetryPanelPinned: true,
  vuTimer: null
};

const el = {
  connPill: document.getElementById('connPill'),
  connLabel: document.getElementById('connLabel'),
  layoutBtns: document.querySelectorAll('.layout-btn'),
  btnMinimize: document.getElementById('btnMinimize'),
  btnMaximize: document.getElementById('btnMaximize'),
  btnClose: document.getElementById('btnClose'),
  btnSettingsTop: document.getElementById('btnSettingsTop'),
  btnDiagnosticsTop: document.getElementById('btnDiagnosticsTop'),

  btnOpenAddFriend: document.getElementById('btnOpenAddFriend'),
  btnStudioAddFriend: document.getElementById('btnStudioAddFriend'),
  btnCompactBroadcast: document.getElementById('btnCompactBroadcast'),
  friendSearchInput: document.getElementById('friendSearchInput'),
  friendsCountLabel: document.getElementById('friendsCountLabel'),
  liveCountLabel: document.getElementById('liveCountLabel'),
  sidebarFriendsList: document.getElementById('sidebarFriendsList'),
  studioFriendsGrid: document.getElementById('studioFriendsGrid'),

  selfAvatar: document.getElementById('selfAvatar'),
  selfInitial: document.getElementById('selfInitial'),
  selfStatusDot: document.getElementById('selfStatusDot'),
  selfDisplayName: document.getElementById('selfDisplayName'),
  selfFriendCode: document.getElementById('selfFriendCode'),
  btnQuickMicLock: document.getElementById('btnQuickMicLock'),
  btnOpenSettings: document.getElementById('btnOpenSettings'),

  stageStatusTitle: document.getElementById('stageStatusTitle'),
  telemetryPill: document.getElementById('telemetryPill'),
  btnToggleTelemetryPanel: document.getElementById('btnToggleTelemetryPanel'),
  liveTelemetryPanel: document.getElementById('liveTelemetryPanel'),
  telCapturedFps: document.getElementById('telCapturedFps'),
  telCapturedSub: document.getElementById('telCapturedSub'),
  telSentFps: document.getElementById('telSentFps'),
  telSentSub: document.getElementById('telSentSub'),
  telDecodedFps: document.getElementById('telDecodedFps'),
  telDecodedSub: document.getElementById('telDecodedSub'),
  telBitrate: document.getElementById('telBitrate'),
  telBitrateSub: document.getElementById('telBitrateSub'),
  telPacketsLost: document.getElementById('telPacketsLost'),
  telPacketsLostSub: document.getElementById('telPacketsLostSub'),
  telBottleneckBadge: document.getElementById('telBottleneckBadge'),
  btnMainBroadcast: document.getElementById('btnMainBroadcast'),

  ownBroadcastBanner: document.getElementById('ownBroadcastBanner'),
  ownStreamModeBadge: document.getElementById('ownStreamModeBadge'),
  ownStreamSummary: document.getElementById('ownStreamSummary'),
  ownStreamViewers: document.getElementById('ownStreamViewers'),
  liveProfileBtns: document.querySelectorAll('.live-profile-btn'),
  btnToggleLiveSysAudio: document.getElementById('btnToggleLiveSysAudio'),
  btnToggleLiveMicLock: document.getElementById('btnToggleLiveMicLock'),
  btnEditLivePrivacy: document.getElementById('btnEditLivePrivacy'),
  btnStopBroadcast: document.getElementById('btnStopBroadcast'),

  videoFrame: document.getElementById('videoFrame'),
  remoteVideo: document.getElementById('remoteVideo'),
  localPreviewVideo: document.getElementById('localPreviewVideo'),
  videoPlaceholder: document.getElementById('videoPlaceholder'),
  videoOverlayTop: document.getElementById('videoOverlayTop'),
  overlayLiveBadge: document.getElementById('overlayLiveBadge'),
  videoOverlayBottom: document.getElementById('videoOverlayBottom'),
  btnMuteRemote: document.getElementById('btnMuteRemote'),
  remoteVolumeSlider: document.getElementById('remoteVolumeSlider'),
  btnHotSwapNow: document.getElementById('btnHotSwapNow'),
  btnPopoutCurrent: document.getElementById('btnPopoutCurrent'),
  btnFullscreen: document.getElementById('btnFullscreen'),
  btnStopWatching: document.getElementById('btnStopWatching'),

  dockSelfLabel: document.getElementById('dockSelfLabel'),
  dockBtnBroadcast: document.getElementById('dockBtnBroadcast'),
  dockBtnMicLock: document.getElementById('dockBtnMicLock'),
  dockBtnDiagnostics: document.getElementById('dockBtnDiagnostics'),
  dockBtnAddFriend: document.getElementById('dockBtnAddFriend'),

  onboardingModal: document.getElementById('onboardingModal'),
  onboardingNameInput: document.getElementById('onboardingNameInput'),
  onboardingServerInput: document.getElementById('onboardingServerInput'),
  btnSaveOnboarding: document.getElementById('btnSaveOnboarding'),

  addFriendModal: document.getElementById('addFriendModal'),
  modalOwnCode: document.getElementById('modalOwnCode'),
  btnCopyOwnCode: document.getElementById('btnCopyOwnCode'),
  addFriendCodeInput: document.getElementById('addFriendCodeInput'),
  btnConfirmAddFriend: document.getElementById('btnConfirmAddFriend'),

  broadcastModal: document.getElementById('broadcastModal'),
  tabScreensBtn: document.getElementById('tabScreensBtn'),
  tabWindowsBtn: document.getElementById('tabWindowsBtn'),
  tabScreensCount: document.getElementById('tabScreensCount'),
  tabWindowsCount: document.getElementById('tabWindowsCount'),
  windowSearchInput: document.getElementById('windowSearchInput'),
  screensGrid: document.getElementById('screensGrid'),
  windowsGrid: document.getElementById('windowsGrid'),
  btnRefreshSources: document.getElementById('btnRefreshSources'),
  streamProfilePills: document.querySelectorAll('.profile-pill'),
  streamProfileDesc: document.getElementById('streamProfileDesc'),
  resolutionSelect: document.getElementById('resolutionSelect'),
  fpsPills: document.querySelectorAll('.fps-pill'),
  videoPresetBadge: document.getElementById('videoPresetBadge'),
  toggleCfrLock: document.getElementById('toggleCfrLock'),
  codecSelect: document.getElementById('codecSelect'),
  toggleSystemAudio: document.getElementById('toggleSystemAudio'),
  audioModeOptions: document.getElementById('audioModeOptions'),
  audioModeSelect: document.getElementById('audioModeSelect'),
  wasapiAppRow: document.getElementById('wasapiAppRow'),
  wasapiProcessSelect: document.getElementById('wasapiProcessSelect'),
  btnRefreshProcesses: document.getElementById('btnRefreshProcesses'),
  wasapiHelperNotice: document.getElementById('wasapiHelperNotice'),
  virtualDeviceRow: document.getElementById('virtualDeviceRow'),
  virtualAudioDeviceSelect: document.getElementById('virtualAudioDeviceSelect'),
  toggleMicEnabled: document.getElementById('toggleMicEnabled'),
  toggleMicLocked: document.getElementById('toggleMicLocked'),
  modalMicVu: document.getElementById('modalMicVu'),

  modeBtnPublic: document.getElementById('modeBtnPublic'),
  modeBtnPrivate: document.getElementById('modeBtnPrivate'),
  privateChecklistSection: document.getElementById('privateChecklistSection'),
  selectedPrivateCount: document.getElementById('selectedPrivateCount'),
  privateFriendsChecklist: document.getElementById('privateFriendsChecklist'),
  btnSelectAllPrivate: document.getElementById('btnSelectAllPrivate'),
  btnClearAllPrivate: document.getElementById('btnClearAllPrivate'),
  publicInfoBanner: document.getElementById('publicInfoBanner'),
  btnStartBroadcastConfirm: document.getElementById('btnStartBroadcastConfirm'),

  editPrivacyModal: document.getElementById('editPrivacyModal'),
  liveModePublicBtn: document.getElementById('liveModePublicBtn'),
  liveModePrivateBtn: document.getElementById('liveModePrivateBtn'),
  livePrivacyChecklistWrap: document.getElementById('livePrivacyChecklistWrap'),
  livePrivacyChecklist: document.getElementById('livePrivacyChecklist'),
  btnApplyLivePrivacy: document.getElementById('btnApplyLivePrivacy'),

  settingsModal: document.getElementById('settingsModal'),
  settingsNameInput: document.getElementById('settingsNameInput'),
  settingsServerInput: document.getElementById('settingsServerInput'),
  hostTopPill: document.getElementById('hostTopPill'),
  hostServerStatusText: document.getElementById('hostServerStatusText'),
  hostServerPortInput: document.getElementById('hostServerPortInput'),
  btnToggleHostServer: document.getElementById('btnToggleHostServer'),
  hostServerShareBox: document.getElementById('hostServerShareBox'),
  hostLanUrlText: document.getElementById('hostLanUrlText'),
  btnCopyHostLan: document.getElementById('btnCopyHostLan'),
  hostTunnelCmdText: document.getElementById('hostTunnelCmdText'),
  btnCopyHostTunnel: document.getElementById('btnCopyHostTunnel'),
  minimizeToTray: document.getElementById('minimizeToTray'),
  settingsAutoRecovery: document.getElementById('settingsAutoRecovery'),
  settingsPreventiveRefresh: document.getElementById('settingsPreventiveRefresh'),
  settingsCaptureEngine: document.getElementById('settingsCaptureEngine'),
  settingsCaptureEngineHint: document.getElementById('settingsCaptureEngineHint'),
  settingsWasapiStatus: document.getElementById('settingsWasapiStatus'),
  btnSaveSettings: document.getElementById('btnSaveSettings'),
  btnExportProfile: document.getElementById('btnExportProfile'),
  btnImportProfile: document.getElementById('btnImportProfile'),

  diagnosticsModal: document.getElementById('diagnosticsModal'),
  diagResFps: document.getElementById('diagResFps'),
  diagBitrateCodec: document.getElementById('diagBitrateCodec'),
  diagRttJb: document.getElementById('diagRttJb'),
  diagLimitHotSwap: document.getElementById('diagLimitHotSwap'),
  diagCountersLine: document.getElementById('diagCountersLine'),
  diagLogBox: document.getElementById('diagLogBox'),
  btnOpenLogsFolder: document.getElementById('btnOpenLogsFolder'),
  btnCopyDiagSummary: document.getElementById('btnCopyDiagSummary'),
  btnExportDiagJson: document.getElementById('btnExportDiagJson'),

  toastContainer: document.getElementById('toastContainer')
};

const updatePip = createPip(el.localPreviewVideo, el.remoteVideo,
  document.getElementById('pipControls'), document.getElementById('pipSwap'),
  document.getElementById('pipToggle'), data => window.ninjaAPI.submitAutoDiagnostic('stage', data));

function syncPip() {
  updatePip(state.ownStream ? rtc.composedBroadcastStream ?? null : null,
    Boolean(state.watchingFriendId), document.body.classList.contains('layout-compact') || window.innerWidth < 520);
}
window.addEventListener('resize', syncPip);

function showToast(message, variant = 'info') {
  const node = document.createElement('div');
  node.className = `toast ${variant}`;
  node.textContent = message;
  el.toastContainer.appendChild(node);
  setTimeout(() => node.remove(), 4200);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function openModal(modalEl) { modalEl.classList.add('open'); }
function closeModal(modalEl) { modalEl.classList.remove('open'); }
function getInitials(name) { return String(name || 'U').trim().slice(0, 2).toUpperCase(); }

// ===== Layouts =====
async function setLayoutMode(mode, persist = true) {
  const valid = ['sidebar', 'studio', 'compact'].includes(mode) ? mode : 'sidebar';
  document.body.classList.remove('layout-sidebar', 'layout-studio', 'layout-compact');
  document.body.classList.add(`layout-${valid}`);

  el.layoutBtns.forEach((btn) => btn.classList.toggle('active', btn.dataset.layout === valid));
  syncPip();
  el.btnCompactBroadcast.classList.toggle('hidden', valid !== 'compact');
  el.btnStudioAddFriend.classList.toggle('hidden', valid !== 'studio');

  await window.ninjaAPI.applyWindowMode(valid);
  if (persist && state.profile) {
    state.profile = await window.ninjaAPI.updateProfile({ layoutMode: valid });
  }
}

// ===== Perfil Próprio =====
function renderSelfProfile() {
  if (!state.profile) return;
  const { displayName, friendCode, avatarColor } = state.profile;
  el.selfAvatar.style.background = avatarColor || '#6366f1';
  el.selfInitial.textContent = getInitials(displayName);
  el.selfDisplayName.textContent = displayName || 'Sem nome';
  el.selfFriendCode.textContent = `ID: #${friendCode}`;
  el.modalOwnCode.textContent = `#${friendCode}`;
  el.dockSelfLabel.textContent = `${displayName} • #${friendCode}`;

  el.selfStatusDot.className = 'status-dot ' + (
    state.ownStream ? (state.ownStream.mode === 'private' ? 'private' : 'live') : 'online'
  );
  renderMicLockIndicators();
}

function renderMicLockIndicators() {
  const locked = state.micLocked;
  el.btnQuickMicLock.classList.toggle('locked', locked);
  el.btnQuickMicLock.textContent = locked ? '🔒' : (state.micEnabled ? '🎙️' : '🔇');
  el.btnQuickMicLock.title = locked
    ? 'Microfone BLOQUEADO fisicamente (clique para desbloquear)'
    : 'Microfone desbloqueado (clique para travar novamente)';
  el.dockBtnMicLock.textContent = locked ? '🔒 Mic Bloqueado' : (state.micEnabled ? '🎙️ Mic Ativo' : '🔇 Mic Mudo');
  el.btnToggleLiveMicLock.textContent = locked
    ? '🔒 Mic Bloqueado'
    : (state.micEnabled ? '🎙️ Mic ON (Travar)' : '🔓 Mic OFF (Travar)');
}

// ===== Amigos =====
function getSortedFriends() {
  const query = (el.friendSearchInput.value || '').trim().toLowerCase();
  const list = Array.from(state.friends.values()).filter((f) => {
    if (!query) return true;
    return f.displayName.toLowerCase().includes(query) || (f.friendCode || '').toLowerCase().includes(query);
  });
  const weight = { live: 0, online: 1, offline: 2 };
  return list.sort((a, b) => {
    const wa = weight[a.status] ?? 2;
    const wb = weight[b.status] ?? 2;
    if (wa !== wb) return wa - wb;
    return a.displayName.localeCompare(b.displayName);
  });
}

function renderFriends() {
  const list = getSortedFriends();
  const total = state.friends.size;
  const liveCount = Array.from(state.friends.values()).filter((f) => f.status === 'live').length;

  el.friendsCountLabel.textContent = String(total);
  el.liveCountLabel.textContent = liveCount > 0 ? `${liveCount} ao vivo` : '';

  el.sidebarFriendsList.innerHTML = '';
  if (list.length === 0) {
    el.sidebarFriendsList.innerHTML = `
      <div style="padding:18px 10px; text-align:center; color:var(--text-muted); font-size:12.5px;">
        Nenhum amigo na lista ainda.<br/>Clique em <strong>+ Adicionar Amigo</strong> e informe o código <code>#XXXX</code>.
      </div>`;
  } else {
    for (const friend of list) {
      const isLive = friend.status === 'live' && friend.stream;
      const isPrivate = isLive && friend.stream.mode === 'private';
      const isWatching = state.watchingFriendId === friend.userId;

      const row = document.createElement('div');
      row.className = `friend-row ${isLive ? (isPrivate ? 'is-private-live' : 'is-live') : ''} ${isWatching ? 'is-watching' : ''}`;

      const dotClass = isLive ? (isPrivate ? 'private' : 'live') : friend.status;
      const subHtml = isLive
        ? `<span class="live-badge ${isPrivate ? 'private' : ''}">${isPrivate ? '🔒 PRIVADO' : 'AO VIVO'}</span><span>${escapeHtml(friend.stream.sourceLabel)}</span>`
        : `<span>${friend.status === 'online' ? 'Online' : 'Offline'}</span>`;

      row.innerHTML = `
        <div class="avatar" style="background:${escapeHtml(friend.avatarColor || '#10b981')}">
          <span>${getInitials(friend.displayName)}</span>
          <span class="status-dot ${dotClass}"></span>
        </div>
        <div class="friend-meta">
          <div class="friend-name">${escapeHtml(friend.displayName)}</div>
          <div class="friend-sub">${subHtml}</div>
        </div>
        <div class="friend-actions"></div>
      `;

      const actions = row.querySelector('.friend-actions');
      if (isLive) {
        const watchBtn = document.createElement('button');
        watchBtn.className = `btn btn-sm ${isWatching ? 'btn-danger' : (isPrivate ? 'btn-amber' : 'btn-primary')}`;
        watchBtn.textContent = isWatching ? 'Sair' : 'Ver';
        watchBtn.addEventListener('click', () => {
          if (isWatching) stopWatchingFriend();
          else if (document.body.classList.contains('layout-compact')) openFriendInPopout(friend);
          else watchFriendInline(friend);
        });
        actions.appendChild(watchBtn);

        if (!document.body.classList.contains('layout-compact')) {
          const popBtn = document.createElement('button');
          popBtn.className = 'icon-btn';
          popBtn.title = 'Abrir em janela flutuante destacável';
          popBtn.textContent = '🗗';
          popBtn.addEventListener('click', () => openFriendInPopout(friend));
          actions.appendChild(popBtn);
        }
      }
      el.sidebarFriendsList.appendChild(row);
    }
  }

  // Modo Studio Pro (Grade de Cartões)
  el.studioFriendsGrid.innerHTML = '';
  if (list.length === 0) {
    el.studioFriendsGrid.innerHTML = `
      <div class="card-box" style="grid-column:1/-1; text-align:center; padding:34px;">
        <h3>Sua sala de amigos está vazia</h3>
        <p style="color:var(--text-secondary);">Compartilhe seu código <strong>#${escapeHtml(state.profile?.friendCode || '')}</strong> ou adicione um amigo para ver quem está transmitindo.</p>
      </div>`;
  } else {
    for (const friend of list) {
      const isLive = friend.status === 'live' && friend.stream;
      const isPrivate = isLive && friend.stream.mode === 'private';

      const card = document.createElement('div');
      card.className = `studio-card ${isLive ? (isPrivate ? 'private-live' : 'live') : ''}`;
      card.innerHTML = `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px;">
          <div style="display:flex; align-items:center; gap:10px; min-width:0;">
            <div class="avatar" style="background:${escapeHtml(friend.avatarColor || '#10b981')}">
              <span>${getInitials(friend.displayName)}</span>
              <span class="status-dot ${isLive ? (isPrivate ? 'private' : 'live') : friend.status}"></span>
            </div>
            <div style="min-width:0;">
              <div class="friend-name">${escapeHtml(friend.displayName)}</div>
              <div style="font-size:11.5px; color:var(--text-secondary);">#${escapeHtml(friend.friendCode || '')}</div>
            </div>
          </div>
          ${isLive
            ? `<span class="live-badge ${isPrivate ? 'private' : ''}">${isPrivate ? '🔒 PRIVADO' : 'AO VIVO'}</span>`
            : `<span style="font-size:12px; color:${friend.status === 'online' ? 'var(--emerald)' : 'var(--text-muted)'};">${friend.status === 'online' ? 'Online' : 'Offline'}</span>`}
        </div>
        <div class="studio-card-preview">
          ${isLive
            ? `<div style="font-size:13px; color:#fff; font-weight:600;">🖥️ ${escapeHtml(friend.stream.sourceLabel)}</div>
               <div style="font-size:11.5px;">${escapeHtml(friend.stream.quality || '1080p60')} • ${friend.stream.hasSystemAudio ? '🔊 Com som' : '🔇 Sem som'} • ${friend.stream.viewerCount || 0} assistindo</div>`
            : `<div style="font-size:12px;">${friend.status === 'online' ? 'Conectado • sem transmissão ativa' : 'Desconectado'}</div>`}
        </div>
        <div style="display:flex; gap:8px;">
          ${isLive
            ? `<button class="btn ${isPrivate ? 'btn-amber' : 'btn-emerald'} btn-sm" style="flex:1;" data-watch-id="${friend.userId}">Assistir</button>
               <button class="btn btn-ghost btn-sm" data-popout-id="${friend.userId}" title="Abrir em janela flutuante">🗗 Destacar</button>`
            : `<button class="btn btn-ghost btn-sm" style="flex:1;" disabled>Aguardando transmissão</button>`}
        </div>
      `;

      const watchBtn = card.querySelector('[data-watch-id]');
      if (watchBtn) {
        watchBtn.addEventListener('click', () => {
          setLayoutMode('sidebar', false);
          watchFriendInline(friend);
        });
      }
      const popBtn = card.querySelector('[data-popout-id]');
      if (popBtn) popBtn.addEventListener('click', () => openFriendInPopout(friend));

      el.studioFriendsGrid.appendChild(card);
    }
  }
}

// ===== Assistir Amigo =====
// Sem peers, a captura nativa pode não emitir estatísticas.
function syncTelemetryWait() {
  const watching = Boolean(state.watchingFriendId);
  const live = state.ownStream;
  el.liveTelemetryPanel.classList.toggle('hidden', !(watching || live) || !state.telemetryPanelPinned);
  if (!watching && !live) return false;
  const waiting = watching
    ? (!el.remoteVideo.srcObject || el.remoteVideo.readyState < 2 ? 'Aguardando vídeo...' : '')
    : ((live.viewers?.length ?? live.viewerCount ?? 0) === 0 ? 'Aguardando espectador...' : '');
  if (waiting || el.telBottleneckBadge.textContent.startsWith('Aguardando ')) {
    el.telBottleneckBadge.className = 'tel-verdict ok';
    el.telBottleneckBadge.textContent = waiting || 'Medindo desempenho...';
    el.telemetryPill.textContent = el.telBottleneckBadge.textContent;
  }
  return Boolean(waiting);
}

function watchFriendInline(friend) {
  if (!friend || !friend.stream) return;
  state.watchingFriendId = friend.userId;
  el.remoteVideo.srcObject = null;
  syncTelemetryWait();

  syncPip();
  el.videoPlaceholder.classList.add('hidden');
  el.videoOverlayTop.classList.remove('hidden');
  el.videoOverlayBottom.classList.remove('hidden');
  el.telemetryPill.classList.remove('hidden');

  const isPriv = friend.stream.mode === 'private';
  el.overlayLiveBadge.className = `live-badge ${isPriv ? 'private' : ''}`;
  el.overlayLiveBadge.textContent = isPriv ? `🔒 AO VIVO PRIVADO • ${friend.displayName}` : `AO VIVO • ${friend.displayName}`;
  el.stageStatusTitle.textContent = `Assistindo: ${friend.displayName} (${friend.stream.sourceLabel})`;

  rtc.startWatching(friend.userId, friend.stream.streamId, friend.stream.quality || '1080p60');
  renderFriends();
}

function stopWatchingFriend() {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {});
  }
  if (el.videoFrame.classList.contains('pseudo-fullscreen')) {
    el.videoFrame.classList.remove('pseudo-fullscreen', 'fs-controls-visible');
    window.ninjaAPI.toggleFullscreenWindow?.(false).catch(() => {});
  }
  rtc.stopWatching(true);
  state.watchingFriendId = null;
  syncPip();
  el.videoOverlayTop.classList.add('hidden');
  el.videoOverlayBottom.classList.add('hidden');
  el.telemetryPill.classList.add('hidden');
  if (!state.ownStream) el.liveTelemetryPanel.classList.add('hidden');

  if (state.ownStream && rtc.composedBroadcastStream) {
    showLocalBroadcastPreview();
    syncTelemetryWait();
  } else {
    el.videoPlaceholder.classList.remove('hidden');
    el.stageStatusTitle.textContent = 'Nenhum amigo sendo assistido';
  }
  renderFriends();
}

function openFriendInPopout(friend) {
  if (!friend || !friend.stream) return;
  if (!signaling.sessionToken) {
    showToast('Aguarde a conexão com o servidor para abrir a janela flutuante.', 'warn');
    return;
  }
  if (state.watchingFriendId === friend.userId) stopWatchingFriend();

  window.ninjaAPI.openPopoutPlayer({
    serverUrl: state.profile.serverUrl,
    userId: state.profile.userId,
    sessionToken: signaling.sessionToken,
    broadcasterId: friend.userId,
    broadcasterName: friend.displayName,
    streamId: friend.stream.streamId,
    sourceLabel: friend.stream.sourceLabel,
    quality: friend.stream.quality || '1080p60',
    mode: friend.stream.mode,
    alwaysOnTop: false
  });
}

function showLocalBroadcastPreview() {
  if (!rtc.composedBroadcastStream) return;
  el.videoPlaceholder.classList.add('hidden');
  el.remoteVideo.classList.add('hidden');
  el.localPreviewVideo.classList.remove('hidden');
  syncPip();
  el.stageStatusTitle.textContent = state.ownStream?.mode === 'private'
    ? `Sua Transmissão (🔒 Modo Privado • ${state.ownStream.allowedIds.length} amigos)`
    : 'Sua Transmissão (👥 Todos os Amigos)';
}

function renderOwnBroadcastBanner() {
  syncTelemetryWait();
  const s = state.ownStream;
  if (!s) {
    el.ownBroadcastBanner.classList.add('hidden');
    el.btnMainBroadcast.textContent = 'Transmitir Tela';
    el.btnMainBroadcast.className = 'btn btn-emerald';
    el.btnCompactBroadcast.textContent = 'Transmitir Agora';
    el.dockBtnBroadcast.textContent = 'Iniciar Transmissão';
    renderSelfProfile();
    return;
  }

  const isPriv = s.mode === 'private';
  el.ownBroadcastBanner.classList.remove('hidden');
  el.ownBroadcastBanner.classList.toggle('private', isPriv);
  el.ownStreamModeBadge.className = `live-badge ${isPriv ? 'private' : ''}`;
  el.ownStreamModeBadge.textContent = isPriv
    ? `🔒 MODO PRIVADO • ${s.allowedIds.length} autorizados`
    : '👥 AO VIVO • TODOS OS AMIGOS';

  el.ownStreamSummary.textContent = `Transmitindo: ${s.sourceLabel} (${s.quality || '1080p60'})`;
  const viewerNames = (s.viewers || []).map((v) => v.displayName);
  el.ownStreamViewers.textContent = viewerNames.length > 0
    ? `Assistindo agora (${viewerNames.length}): ${viewerNames.join(', ')}`
    : (isPriv
      ? `Aguardando espectadores (${s.allowedIds.length} amigos podem ver; o restante vê você apenas como Online)`
      : 'Nenhum amigo assistindo ainda');

  el.btnToggleLiveSysAudio.textContent = state.systemAudioEnabled ? '🔊 Som PC: ON' : '🔇 Som PC: OFF';
  el.btnMainBroadcast.textContent = 'Encerrar Transmissão';
  el.btnMainBroadcast.className = 'btn btn-danger';
  el.btnCompactBroadcast.textContent = 'Encerrar Transmissão';
  el.dockBtnBroadcast.textContent = 'Encerrar Transmissão';
  renderSelfProfile();
}

// ===== Modal de Transmissão (Abas separadas: Telas vs Aplicativos) =====
function setSourceTab(tab) {
  state.activeSourceTab = tab === 'windows' ? 'windows' : 'screens';
  const isScreens = state.activeSourceTab === 'screens';

  el.tabScreensBtn.classList.toggle('active', isScreens);
  el.tabWindowsBtn.classList.toggle('active', !isScreens);
  el.screensGrid.classList.toggle('hidden', !isScreens);
  el.windowsGrid.classList.toggle('hidden', isScreens);
  el.windowSearchInput.classList.toggle('hidden', isScreens);
}

function updateLiveProfileButtons() {
  el.liveProfileBtns.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.liveProfile === state.selectedProfile);
  });
}

function updateVideoPresetPreview() {
  const res = el.resolutionSelect.value || '1080p';
  const fps = state.selectedFps || 60;
  const profileSpec = resolveStreamProfile(state.selectedProfile);
  const key = buildQualityKey(res, fps);
  const preset = resolveQualityPreset(key, null, profileSpec.id);
  const cfrTag = el.toggleCfrLock.checked ? 'CFR' : 'VFR';

  el.streamProfilePills.forEach((btn) => btn.classList.toggle('active', btn.dataset.profile === profileSpec.id));
  if (el.streamProfileDesc) el.streamProfileDesc.textContent = profileSpec.description;
  el.fpsPills.forEach((btn) => btn.classList.toggle('active', Number(btn.dataset.fps) === fps));
  el.videoPresetBadge.textContent = `${res} • ${fps} FPS • ${(preset.startBitrateKbps / 1000).toFixed(1)}–${(preset.maxBitrateKbps / 1000).toFixed(1)} Mbps (${cfrTag})`;
}

async function openBroadcastSetupModal() {
  if (state.ownStream) {
    stopOwnBroadcast();
    return;
  }

  const savedQuality = state.profile?.audioPrefs?.quality || '1080p60';
  const parsed = parseQualityKey(savedQuality);
  el.resolutionSelect.value = parsed.resolution;
  state.selectedFps = parsed.fps;
  state.selectedProfile = state.profile?.audioPrefs?.streamProfile || 'gaming';
  state.cfrEnabled = state.profile?.audioPrefs?.cfrEnabled ?? false;
  el.toggleCfrLock.checked = state.cfrEnabled;
  el.codecSelect.value = normalizeVideoCodec(state.profile?.audioPrefs?.preferredCodec);
  updateVideoPresetPreview();

  await refreshCaptureSources();
  await refreshAudioOptions();
  renderPrivateChecklistInModal();
  updateModalModeUI();
  updateAudioModeVisibility();
  setSourceTab(state.activeSourceTab);
  openModal(el.broadcastModal);
}

async function refreshCaptureSources() {
  el.screensGrid.innerHTML = '<div style="color:var(--text-secondary); font-size:12px;">Detectando monitores...</div>';
  el.windowsGrid.innerHTML = '<div style="color:var(--text-secondary); font-size:12px;">Detectando aplicativos...</div>';

  const { screens = [], windows = [] } = await window.ninjaAPI.getDesktopSources();
  state.screenSources = screens;
  state.windowSources = windows;

  el.tabScreensCount.textContent = String(screens.length);
  el.tabWindowsCount.textContent = String(windows.length);

  const all = [...screens, ...windows];
  if (!state.selectedSourceId || !all.some((s) => s.id === state.selectedSourceId)) {
    const first = screens[0] || windows[0] || null;
    state.selectedSourceId = first ? first.id : null;
    state.selectedSourceName = first ? first.name : '';
  }

  renderScreensGrid();
  renderWindowsGrid();
}

function renderScreensGrid() {
  el.screensGrid.innerHTML = '';
  if (state.screenSources.length === 0) {
    el.screensGrid.innerHTML = '<div style="color:var(--danger); font-size:12px;">Nenhuma tela detectada.</div>';
    return;
  }

  for (const src of state.screenSources) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = `source-tile ${src.id === state.selectedSourceId ? 'selected' : ''}`;
    tile.innerHTML = `
      <img src="${src.thumbnailDataUrl}" alt="" />
      <div class="source-tile-name">🖥️ ${escapeHtml(src.name)}</div>
      <div class="source-tile-sub">${escapeHtml(src.resolution || 'Monitor conectado')}</div>
    `;
    tile.addEventListener('click', () => selectSource(src));
    el.screensGrid.appendChild(tile);
  }
}

function renderWindowsGrid() {
  const filter = (el.windowSearchInput.value || '').trim().toLowerCase();
  const filtered = state.windowSources.filter((w) => !filter || w.name.toLowerCase().includes(filter));

  el.windowsGrid.innerHTML = '';
  if (filtered.length === 0) {
    el.windowsGrid.innerHTML = '<div style="color:var(--text-muted); font-size:12px; padding:8px;">Nenhum aplicativo encontrado com esse filtro.</div>';
    return;
  }

  for (const src of filtered) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = `source-tile ${src.id === state.selectedSourceId ? 'selected' : ''}`;
    const iconHtml = src.appIconDataUrl ? `<img class="source-app-icon" src="${src.appIconDataUrl}" alt="" />` : '<span>🪟</span>';
    tile.innerHTML = `
      <img src="${src.thumbnailDataUrl}" alt="" />
      <div class="source-tile-header">
        ${iconHtml}
        <div class="source-tile-name">${escapeHtml(src.name)}</div>
      </div>
    `;
    tile.addEventListener('click', () => selectSource(src));
    el.windowsGrid.appendChild(tile);
  }
}

function selectSource(src) {
  state.selectedSourceId = src.id;
  state.selectedSourceName = src.name;
  renderScreensGrid();
  renderWindowsGrid();
}

async function refreshAudioOptions() {
  state.audioHelperInfo = await window.ninjaAPI.getAudioHelperInfo();
  state.runningApps = await window.ninjaAPI.listRunningApps();

  el.wasapiProcessSelect.innerHTML = '';
  const { callApps, otherApps } = state.runningApps;

  if (callApps.length > 0) {
    const grp = document.createElement('optgroup');
    grp.label = 'Apps de Call detectados (Recomendado excluir)';
    for (const app of callApps) {
      const opt = document.createElement('option');
      const rootPid = app.rootPid || app.pid;
      const procCount = app.processCount || (app.pids ? app.pids.length : 1);
      opt.value = String(rootPid);
      opt.dataset.processName = app.name;
      opt.textContent = `${app.name} (PID raiz ${rootPid} · ${procCount} procs)`;
      grp.appendChild(opt);
    }
    el.wasapiProcessSelect.appendChild(grp);
  }

  if (otherApps.length > 0) {
    const grp2 = document.createElement('optgroup');
    grp2.label = 'Outros aplicativos / jogos em execução';
    for (const app of otherApps) {
      const opt = document.createElement('option');
      const rootPid = app.rootPid || app.pid;
      const procCount = app.processCount || (app.pids ? app.pids.length : 1);
      opt.value = String(rootPid);
      opt.dataset.processName = app.name;
      opt.textContent = `${app.name} (PID raiz ${rootPid} · ${procCount} procs)`;
      grp2.appendChild(opt);
    }
    el.wasapiProcessSelect.appendChild(grp2);
  }

  if (el.wasapiProcessSelect.options.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'Nenhum processo Windows listado';
    el.wasapiProcessSelect.appendChild(opt);
  }

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const audioInputs = devices.filter((d) => d.kind === 'audioinput');
    el.virtualAudioDeviceSelect.innerHTML = '';
    for (const dev of audioInputs) {
      const opt = document.createElement('option');
      opt.value = dev.deviceId;
      opt.textContent = dev.label || `Dispositivo de áudio (${dev.deviceId.slice(0, 6)})`;
      el.virtualAudioDeviceSelect.appendChild(opt);
    }
  } catch { /* ignore */ }

  if (
    state.audioHelperInfo?.available &&
    callApps.length > 0 &&
    el.audioModeSelect.value === 'system-loopback' &&
    !state.profile?.audioPrefs?.audioModeExplicit
  ) {
    el.audioModeSelect.value = 'wasapi-exclude';
  }

  el.toggleMicLocked.checked = state.micLocked;
  el.toggleMicEnabled.checked = !state.micLocked && state.micEnabled;
  el.toggleMicEnabled.disabled = state.micLocked;
}

function updateAudioModeVisibility() {
  const sysOn = el.toggleSystemAudio.checked;
  el.audioModeOptions.classList.toggle('hidden', !sysOn);
  const mode = el.audioModeSelect.value;

  const isWasapi = mode === 'wasapi-exclude' || mode === 'wasapi-include';
  el.wasapiAppRow.classList.toggle('hidden', !isWasapi);
  el.virtualDeviceRow.classList.toggle('hidden', mode !== 'virtual-device');

  if (isWasapi && !state.audioHelperInfo.available) {
    el.wasapiHelperNotice.classList.remove('hidden');
    el.wasapiHelperNotice.innerHTML =
      'Helper nativo Windows WASAPI ainda não compilado. Execute <code>npm.cmd run build:audio-helper</code> (ou use <strong>Cabo Virtual / Loopback Padrão</strong>).';
  } else {
    el.wasapiHelperNotice.classList.add('hidden');
  }
}

function updateModalModeUI() {
  const isPriv = state.modalStreamMode === 'private';
  el.modeBtnPublic.className = `mode-card ${!isPriv ? 'active-public' : ''}`;
  el.modeBtnPrivate.className = `mode-card ${isPriv ? 'active-private' : ''}`;
  el.privateChecklistSection.classList.toggle('hidden', !isPriv);
  el.publicInfoBanner.classList.toggle('hidden', isPriv);

  if (isPriv) {
    const count = state.modalSelectedFriendIds.size;
    el.selectedPrivateCount.textContent = `${count} de ${state.friends.size}`;
    el.btnStartBroadcastConfirm.className = 'btn btn-amber';
    el.btnStartBroadcastConfirm.textContent = `Iniciar Transmissão Privada (${count})`;
  } else {
    el.btnStartBroadcastConfirm.className = 'btn btn-emerald';
    el.btnStartBroadcastConfirm.textContent = 'Iniciar Transmissão';
  }
}

function renderPrivateChecklistInModal() {
  el.privateFriendsChecklist.innerHTML = '';
  const all = Array.from(state.friends.values());
  if (all.length === 0) {
    el.privateFriendsChecklist.innerHTML = '<div style="font-size:12px; color:var(--text-muted); padding:8px;">Adicione amigos antes de selecionar no Modo Privado.</div>';
    return;
  }

  for (const friend of all) {
    const label = document.createElement('label');
    label.className = 'check-item';
    const checked = state.modalSelectedFriendIds.has(friend.userId);
    label.innerHTML = `
      <input type="checkbox" ${checked ? 'checked' : ''} />
      <div class="avatar" style="width:28px; height:28px; font-size:11px; background:${escapeHtml(friend.avatarColor || '#10b981')}">${getInitials(friend.displayName)}</div>
      <div style="flex:1;">
        <div style="font-weight:600; font-size:13px;">${escapeHtml(friend.displayName)}</div>
        <div style="font-size:11px; color:var(--text-secondary);">${friend.status === 'offline' ? 'Offline' : 'Online'}</div>
      </div>
    `;
    const cb = label.querySelector('input');
    cb.addEventListener('change', () => {
      if (cb.checked) state.modalSelectedFriendIds.add(friend.userId);
      else state.modalSelectedFriendIds.delete(friend.userId);
      updateModalModeUI();
    });
    el.privateFriendsChecklist.appendChild(label);
  }
}

async function confirmAndStartBroadcast() {
  if (!state.selectedSourceId) {
    showToast('Selecione uma tela ou aplicativo para transmitir.', 'warn');
    return;
  }
  if (state.modalStreamMode === 'private' && state.modalSelectedFriendIds.size === 0) {
    showToast('No Modo Privado, selecione pelo menos 1 amigo.', 'warn');
    return;
  }

  const audioMode = el.audioModeSelect.value;
  const sysAudioOn = el.toggleSystemAudio.checked;
  const micLocked = el.toggleMicLocked.checked;
  const micEnabled = !micLocked && el.toggleMicEnabled.checked;
  const resolution = el.resolutionSelect.value || '1080p';
  const targetFps = state.selectedFps || 60;
  const quality = buildQualityKey(resolution, targetFps);
  const cfrEnabled = el.toggleCfrLock.checked;
  const preferredCodec = normalizeVideoCodec(el.codecSelect.value);
  const selectedWasapiOpt = el.wasapiProcessSelect.selectedOptions?.[0];
  const wasapiPid = Number(el.wasapiProcessSelect.value || 0);
  const wasapiProcessName = selectedWasapiOpt?.dataset?.processName || '';
  const virtualDeviceId = el.virtualAudioDeviceSelect.value || '';

  state.systemAudioEnabled = sysAudioOn;
  state.micLocked = micLocked;
  state.micEnabled = micEnabled;
  state.cfrEnabled = cfrEnabled;

  const streamProfile = state.selectedProfile || 'gaming';
  try {
    el.btnStartBroadcastConfirm.disabled = true;
    await window.ninjaAPI.updateProfile({
      audioPrefs: { quality, streamProfile, preferredCodec, cfrEnabled, audioMode, micLocked, systemAudioEnabled: sysAudioOn }
    });
    const { audioWarning, systemAudioEnabled } = await rtc.startLocalBroadcast({
      sourceId: state.selectedSourceId,
      quality,
      streamProfile,
      preferredCodec,
      cfrEnabled,
      audioMode,
      systemAudioEnabled: sysAudioOn,
      wasapiPid,
      wasapiProcessName,
      virtualDeviceId,
      micEnabled,
      micLocked
    });

    state.systemAudioEnabled = systemAudioEnabled;
    if (audioWarning) showToast(audioWarning, 'warn');

    const sent = signaling.send({
      type: 'start_stream',
      mode: state.modalStreamMode,
      allowedIds: Array.from(state.modalSelectedFriendIds),
      sourceLabel: state.selectedSourceName,
      quality,
      audioMode,
      hasSystemAudio: systemAudioEnabled,
      hasMic: micEnabled,
      micLocked
    });

    if (!sent) throw new Error('Servidor desconectado. Tente novamente após reconectar.');
    closeModal(el.broadcastModal);
    startVuLoop();
  } catch (err) {
    rtc.stopLocalBroadcast();
    clearInterval(state.vuTimer);
    diagnostics.recordEvent('error', 'BROADCAST_START_FAILED', { error: err.message, errorName: err.name, errorCode: err.code });
    showToast(`Erro ao capturar tela/áudio: ${err.message}`, 'error');
  } finally {
    el.btnStartBroadcastConfirm.disabled = false;
  }
}

function stopOwnBroadcast() {
  rtc.stopLocalBroadcast();
  signaling.send({ type: 'stop_stream' });
  state.ownStream = null;
  clearInterval(state.vuTimer);
  syncPip();
  if (!state.watchingFriendId) {
    el.videoPlaceholder.classList.remove('hidden');
    el.stageStatusTitle.textContent = 'Nenhum amigo sendo assistido';
  }
  renderOwnBroadcastBanner();
  if (!state.watchingFriendId) {
    el.liveTelemetryPanel.classList.add('hidden');
  }
}

function startVuLoop() {
  clearInterval(state.vuTimer);
  state.vuTimer = setInterval(() => {
    const lvl = Math.round(rtc.getMicLevel() * 100);
    el.modalMicVu.style.width = `${lvl}%`;
  }, 100);
}

// ===== Painel de Diagnóstico =====
function renderDiagnosticsModal() {
  const v = diagnostics.latestViewerStats;
  const b = diagnostics.latestBroadcasterStats;
  const active = state.watchingFriendId ? v : (state.ownStream ? b : (v || b));

  if (active) {
    const cfrInfo = active.cfrMode && active.cfrMode.includes('cfr') ? ' (CFR)' : '';
    el.diagResFps.textContent = `${active.width || 0}x${active.height || 0} @ ${active.fps || 0}fps${cfrInfo}`;
    el.diagBitrateCodec.textContent = `${active.bitrateKbps || 0} kbps • ${active.codec || '--'}`;
    el.diagRttJb.textContent = `${active.rttMs != null ? `${active.rttMs}ms` : '--'} / ${active.jitterBufferDelayMs != null ? `${active.jitterBufferDelayMs}ms` : '--'}`;
    const ice = v?.candidateType || '--';
    const limit = b?.qualityLimitationReason || 'none';
    el.diagLimitHotSwap.textContent = `${ice} • ${limit} • ${diagnostics.counters.hotSwapsSucceeded}/${diagnostics.counters.hotSwapsTriggered}`;
  } else {
    el.diagResFps.textContent = 'Sem transmissão';
    el.diagBitrateCodec.textContent = '--';
    el.diagRttJb.textContent = '--';
    el.diagLimitHotSwap.textContent = `0/0`;
  }

  const c = diagnostics.counters;
  el.diagCountersLine.textContent =
    `Freezes: ${c.freezeEvents} • Drops: ${c.framesDroppedSpikes} • Quedas FPS: ${c.fpsDrops} • Redução Res: ${c.resDownscales} • Perda: ${c.packetLossSpikes} • Jitter: ${c.jitterBufferSpikes} • CPU: ${c.cpuThrottleEvents} • Banda: ${c.bandwidthLimitEvents} • JS: ${c.jsErrors}`;

  const recent = diagnostics.events.slice(-40).reverse();
  el.diagLogBox.innerHTML = '';
  if (recent.length === 0) {
    el.diagLogBox.innerHTML = '<div class="diag-log-row info">Nenhum evento registrado nesta sessão.</div>';
  } else {
    for (const item of recent) {
      const row = document.createElement('div');
      row.className = `diag-log-row ${item.level || 'info'}`;
      row.textContent = `[${item.ts.slice(11, 19)}] ${item.event} ${JSON.stringify(item.details)}`;
      el.diagLogBox.appendChild(row);
    }
  }
}

// ===== Privacidade ao Vivo =====
function openLivePrivacyEditor() {
  if (!state.ownStream) return;
  state.liveEditMode = state.ownStream.mode;
  state.liveEditAllowedIds = new Set(state.ownStream.allowedIds || []);
  renderLivePrivacyEditor();
  openModal(el.editPrivacyModal);
}

function renderLivePrivacyEditor() {
  const isPriv = state.liveEditMode === 'private';
  el.liveModePublicBtn.className = `mode-card ${!isPriv ? 'active-public' : ''}`;
  el.liveModePrivateBtn.className = `mode-card ${isPriv ? 'active-private' : ''}`;
  el.livePrivacyChecklistWrap.classList.toggle('hidden', !isPriv);

  el.livePrivacyChecklist.innerHTML = '';
  for (const friend of state.friends.values()) {
    const label = document.createElement('label');
    label.className = 'check-item';
    const checked = state.liveEditAllowedIds.has(friend.userId);
    label.innerHTML = `
      <input type="checkbox" ${checked ? 'checked' : ''} />
      <span style="flex:1; font-weight:600;">${escapeHtml(friend.displayName)}</span>
      <span style="font-size:11px; color:var(--text-secondary);">${friend.status === 'offline' ? 'Offline' : 'Online'}</span>
    `;
    const cb = label.querySelector('input');
    cb.addEventListener('change', () => {
      if (cb.checked) state.liveEditAllowedIds.add(friend.userId);
      else state.liveEditAllowedIds.delete(friend.userId);
    });
    el.livePrivacyChecklist.appendChild(label);
  }
}

// ===== Eventos de Rede e WebRTC =====
function bindNetworkEvents() {
  signaling.addEventListener('connection', (e) => {
    const ok = e.detail.connected;
    el.connPill.className = `conn-pill ${ok ? 'connected' : 'disconnected'}`;
    el.connLabel.textContent = ok ? 'Conectado' : 'Reconectando...';
  });

  signaling.addEventListener('registered', async (e) => {
    const { friendCode, displayName } = e.detail;
    if (friendCode && state.profile.friendCode !== friendCode) {
      state.profile = await window.ninjaAPI.updateProfile({ friendCode, displayName });
    }
    renderSelfProfile();
  });

  signaling.addEventListener('friends_state', async (e) => {
    state.friends.clear();
    for (const f of (e.detail.friends || [])) {
      state.friends.set(f.userId, f);
      await window.ninjaAPI.upsertLocalFriend(f);
    }
    renderFriends();
  });

  signaling.addEventListener('friend_added', async (e) => {
    const f = e.detail.friend;
    state.friends.set(f.userId, f);
    await window.ninjaAPI.upsertLocalFriend(f);
    renderFriends();
    showToast(`${f.displayName} adicionado à sua lista de amigos!`, 'success');
    closeModal(el.addFriendModal);
    el.addFriendCodeInput.value = '';
  });

  signaling.addEventListener('friend_removed', async (e) => {
    state.friends.delete(e.detail.friendUserId);
    await window.ninjaAPI.removeLocalFriend(e.detail.friendUserId);
    renderFriends();
  });

  signaling.addEventListener('friend_status_changed', async (e) => {
    const f = e.detail.friend;
    const prev = state.friends.get(f.userId);
    state.friends.set(f.userId, f);
    await window.ninjaAPI.upsertLocalFriend(f);

    if (f.status === 'live' && (!prev || prev.status !== 'live')) {
      const privTag = f.stream?.mode === 'private' ? ' (🔒 Privado para você)' : '';
      showToast(`${f.displayName} começou a transmitir${privTag}!`, 'success');
    }

    if (state.watchingFriendId === f.userId && f.status !== 'live') {
      stopWatchingFriend();
      showToast(`${f.displayName} encerrou a transmissão.`, 'info');
    }
    renderFriends();
  });

  signaling.addEventListener('stream_started_ack', (e) => {
    state.ownStream = e.detail.stream;
    rtc.setActiveStreamId(state.ownStream.streamId);
    syncPip();
    if (!state.watchingFriendId) showLocalBroadcastPreview();
    updateLiveProfileButtons();
    renderOwnBroadcastBanner();
    showToast(
      state.ownStream.mode === 'private'
        ? `Transmissão privada ativa para ${state.ownStream.allowedIds.length} amigo(s).`
        : 'Transmissão ativa para todos os seus amigos!',
      'success'
    );
  });

  signaling.addEventListener('stream_access_updated_ack', (e) => {
    state.ownStream = e.detail.stream;
    renderOwnBroadcastBanner();
    showToast('Permissões da transmissão atualizadas ao vivo!', 'success');
  });

  signaling.addEventListener('viewers_updated', (e) => {
    state.ownStream = e.detail.stream;
    renderOwnBroadcastBanner();
  });

  signaling.addEventListener('error', (e) => {
    diagnostics.recordEvent('warn', 'SIGNALING_ERROR', e.detail);
    showToast(e.detail.message || 'Erro no servidor.', 'error');
  });

  el.remoteVideo.addEventListener('loadeddata', syncTelemetryWait);
  rtc.addEventListener('remote-stream', (e) => {
    if (!state.watchingFriendId) return;
    el.remoteVideo.srcObject = e.detail.stream;
    el.remoteVideo.volume = Number(el.remoteVolumeSlider.value);
    if (e.detail.isHotSwap) {
      showToast(`Conexão renovada sem corte em ${e.detail.durationMs}ms!`, 'success');
    }
  });

  rtc.addEventListener('hotswap-status', (e) => {
    if (e.detail.state === 'starting') {
      el.btnHotSwapNow.disabled = true;
      el.btnHotSwapNow.textContent = '⚡ Renovando...';
    } else {
      el.btnHotSwapNow.disabled = false;
      el.btnHotSwapNow.textContent = '⚡ Atualizar Sem Corte';
      if (e.detail.state === 'failed') {
        showToast(`Hot-Swap falhou: ${e.detail.error}`, 'warn');
      }
    }
  });

  const formatHwTag = (impl, powerEfficient) => {
    const clean = String(impl || '').trim();
    const isCpu = /openh264|libvpx|ffmpeg|software/i.test(clean);
    if (powerEfficient === true || (/mediafoundation|nvenc|amf|qsv|d3d11|dxva|external/i.test(clean) && !isCpu)) {
      return `GPU${clean ? ` (${clean.slice(0, 14)})` : ''}`;
    }
    if (powerEfficient === false || isCpu) {
      return `⚠️ CPU${clean ? ` (${clean.slice(0, 14)})` : ''}`;
    }
    return clean ? clean.slice(0, 16) : 'Auto';
  };

  const applyFpsClass = (node, fpsVal, targetFps = 60) => {
    node.classList.remove('good', 'warn', 'bad');
    if (fpsVal == null) return;
    if (fpsVal >= targetFps * 0.85) node.classList.add('good');
    else if (fpsVal >= targetFps * 0.5) node.classList.add('warn');
    else node.classList.add('bad');
  };

  const updateLiveTelemetryPanel = (d, mode) => {
    if (syncTelemetryWait()) return;
    const targetFps = d.targetFps || 60;

    // 1. FPS Capturado
    if (d.capturedFps != null) {
      el.telCapturedFps.textContent = `${d.capturedFps} fps`;
      applyFpsClass(el.telCapturedFps, d.capturedFps, targetFps);
      const rawTxt = d.rawCaptureFps != null
        ? `OS ${d.rawCaptureFps} • CFR ${d.pacedFps ?? d.capturedFps}`
        : `GPU Zero-Copy (${state.activeCaptureEngine.toUpperCase()})`;
      el.telCapturedSub.textContent = rawTxt;
    } else {
      el.telCapturedFps.textContent = '--';
      el.telCapturedFps.classList.remove('good', 'warn', 'bad');
      el.telCapturedSub.textContent = 'Aguardando sender';
    }

    // 2. FPS Enviado
    if (d.sentFps != null) {
      el.telSentFps.textContent = `${d.sentFps} fps`;
      applyFpsClass(el.telSentFps, d.sentFps, targetFps);
      const encTag = formatHwTag(d.encoderImplementation, d.powerEfficientEncoder);
      el.telSentSub.textContent = `${d.codec || 'H264'} • ${encTag}`;
    } else {
      el.telSentFps.textContent = '--';
      el.telSentFps.classList.remove('good', 'warn', 'bad');
      el.telSentSub.textContent = 'Aguardando sender';
    }

    // 3. FPS Decodificado (receptor)
    if (mode === 'viewer' && d.decodedFps != null) {
      el.telDecodedFps.textContent = `${d.decodedFps} fps`;
      applyFpsClass(el.telDecodedFps, d.decodedFps, targetFps);
      const decTag = formatHwTag(d.decoderImplementation, d.powerEfficientDecoder);
      el.telDecodedSub.textContent = `${d.width || 0}x${d.height || 0} • ${decTag}`;
    } else {
      el.telDecodedFps.textContent = mode === 'broadcaster' ? 'Remoto' : '--';
      el.telDecodedFps.classList.remove('good', 'warn', 'bad');
      el.telDecodedSub.textContent = mode === 'broadcaster' ? `${d.peerCount || 0} espectador(es)` : 'Decoder GPU';
    }

    // 4. Bitrate
    const kbps = d.bitrateKbps || 0;
    el.telBitrate.textContent = kbps >= 1000 ? `${(kbps / 1000).toFixed(2)} Mbps` : `${kbps} kbps`;
    el.telBitrateSub.textContent = `${kbps} kbps${d.rttMs != null ? ` • RTT ${d.rttMs}ms` : ''}`;

    // 5. packetsLost
    const lost = d.packetsLost ?? d.remotePacketsLost ?? 0;
    const lostDelta = d.packetsLostDelta ?? 0;
    el.telPacketsLost.textContent = String(lost);
    el.telPacketsLost.classList.remove('good', 'warn', 'bad');
    el.telPacketsLost.classList.add(lostDelta === 0 ? 'good' : (lostDelta < 10 ? 'warn' : 'bad'));
    el.telPacketsLostSub.textContent = `+${lostDelta}/s • ${d.packetLossPct ?? 0}%`;

    // Diagnóstico instantâneo de onde os quadros estão caindo
    const cap = d.capturedFps;
    const sent = d.sentFps;
    const dec = mode === 'viewer' ? d.decodedFps : null;
    const thresh = Math.round(targetFps * 0.8);

    let verdictText = `✅ ${targetFps} FPS estável`;
    let verdictCls = 'ok';

    if (cap != null && cap < thresh) {
      verdictText = `🔴 Queda na Captura (${cap} fps)`;
      verdictCls = 'bad';
    } else if (sent != null && cap != null && sent < cap - 8) {
      verdictText = `🟠 Queda no Encoder (${cap}→${sent} fps)`;
      verdictCls = 'warn';
    } else if (lostDelta >= 5 || (d.packetLossPct ?? 0) >= 2) {
      verdictText = `🟠 Perda na Rede (${lostDelta} pkts/s)`;
      verdictCls = 'warn';
    } else if (dec != null && sent != null && dec < sent - 8) {
      verdictText = `🔴 Queda no Decoder (${sent}→${dec} fps)`;
      verdictCls = 'bad';
    } else if (dec != null && dec < thresh) {
      verdictText = `🟡 FPS abaixo do alvo (${dec}/${targetFps})`;
      verdictCls = 'warn';
    }

    el.telBottleneckBadge.className = `tel-verdict ${verdictCls}`;
    el.telBottleneckBadge.textContent = verdictText;
  };

  rtc.addEventListener('stats', (e) => {
    if (!state.watchingFriendId) return;
    const d = e.detail;
    const res = d.width && d.height ? `${d.width}x${d.height}` : '--';
    const rtt = d.rttMs != null ? `${d.rttMs}ms` : '--';
    const c = d.codec ? ` • ${d.codec}` : '';
    const ice = d.candidateType ? ` • ${d.candidateType}` : '';
    el.telemetryPill.textContent = `${res} ${d.decodedFps}fps${c}${ice} • ${rtt} • ${d.bitrateKbps} kbps • Loss:${d.packetsLost}`;
    updateLiveTelemetryPanel(d, 'viewer');
  });

  rtc.addEventListener('broadcaster-stats', (e) => {
    if (state.watchingFriendId || !state.ownStream) return;
    const d = e.detail;
    const res = d.width && d.height ? `${d.width}x${d.height}` : '--';
    const tag = d.cfrMode && d.cfrMode.includes('cfr') ? ' CFR' : '';
    const c = d.codec ? ` • ${d.codec}` : '';
    el.telemetryPill.classList.remove('hidden');
    el.telemetryPill.textContent = `AO VIVO ${res} Cap:${d.capturedFps} Env:${d.sentFps}fps${tag}${c} • ${d.bitrateKbps} kbps`;
    updateLiveTelemetryPanel(d, 'broadcaster');
  });

  rtc.addEventListener('watch-ended', (e) => {
    stopWatchingFriend();
    showToast(
      e.detail.reason === 'ACCESS_REVOKED'
        ? 'O transmissor removeu seu acesso privado.'
        : 'A transmissão foi encerrada.',
      'warn'
    );
  });

  rtc.addEventListener('local-capture-ended', () => {
    if (state.ownStream) stopOwnBroadcast();
  });

  diagnostics.addEventListener('sample', () => {
    if (el.diagnosticsModal.classList.contains('open')) renderDiagnosticsModal();
  });
  diagnostics.addEventListener('updated', () => {
    if (el.diagnosticsModal.classList.contains('open')) renderDiagnosticsModal();
  });
}

// ===== Listeners de Interface =====
function bindUiEvents() {
  const unsubscribeStatus = window.ninjaAPI.onWasapiStatus(status => {
    if (!status.ok && rtc.composedBroadcastStream) {
      showToast(status.message || 'Falha no WASAPI. Áudio do sistema interrompido.', 'error');
    }
  });
  window.addEventListener('beforeunload', unsubscribeStatus, { once: true });
  el.btnMinimize.addEventListener('click', () => window.ninjaAPI.minimizeWindow());
  el.btnMaximize.addEventListener('click', () => window.ninjaAPI.toggleMaximizeWindow());
  el.btnClose.addEventListener('click', () => window.ninjaAPI.closeWindow());

  el.layoutBtns.forEach((btn) => btn.addEventListener('click', () => setLayoutMode(btn.dataset.layout, true)));

  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(btn.dataset.closeModal);
      if (target) closeModal(target);
    });
  });

  const copyCode = async () => {
    if (!state.profile) return;
    await window.ninjaAPI.copyToClipboard(`#${state.profile.friendCode}`);
    showToast(`Código #${state.profile.friendCode} copiado!`, 'success');
  };
  el.selfFriendCode.addEventListener('click', copyCode);
  el.btnCopyOwnCode.addEventListener('click', copyCode);

  el.friendSearchInput.addEventListener('input', renderFriends);

  const openAdd = () => {
    openModal(el.addFriendModal);
    el.addFriendCodeInput.focus();
  };
  el.btnOpenAddFriend.addEventListener('click', openAdd);
  el.btnStudioAddFriend.addEventListener('click', openAdd);
  el.dockBtnAddFriend.addEventListener('click', openAdd);

  el.btnConfirmAddFriend.addEventListener('click', () => {
    const code = el.addFriendCodeInput.value.trim();
    if (!code) return;
    signaling.send({ type: 'add_friend_by_code', friendCode: code });
  });
  el.addFriendCodeInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') el.btnConfirmAddFriend.click();
  });

  // Transmissão e Abas Telas / Aplicativos
  el.btnMainBroadcast.addEventListener('click', openBroadcastSetupModal);
  el.btnCompactBroadcast.addEventListener('click', openBroadcastSetupModal);
  el.dockBtnBroadcast.addEventListener('click', openBroadcastSetupModal);
  el.btnStopBroadcast.addEventListener('click', stopOwnBroadcast);

  el.streamProfilePills.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedProfile = btn.dataset.profile || 'gaming';
      updateVideoPresetPreview();
    });
  });
  el.liveProfileBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      const nextProfile = btn.dataset.liveProfile || 'gaming';
      state.selectedProfile = nextProfile;
      updateLiveProfileButtons();
      const res = await rtc.setLiveStreamProfile(nextProfile);
      await window.ninjaAPI.updateProfile({ audioPrefs: { streamProfile: nextProfile } });
      showToast(`Perfil alterado ao vivo: ${res.profile.label} (${res.profile.degradationPreference})`, 'success');
    });
  });
  el.resolutionSelect.addEventListener('change', updateVideoPresetPreview);
  el.toggleCfrLock.addEventListener('change', updateVideoPresetPreview);
  el.fpsPills.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.selectedFps = Number(btn.dataset.fps) || 60;
      updateVideoPresetPreview();
    });
  });

  el.tabScreensBtn.addEventListener('click', () => setSourceTab('screens'));
  el.tabWindowsBtn.addEventListener('click', () => setSourceTab('windows'));
  el.windowSearchInput.addEventListener('input', renderWindowsGrid);

  el.btnRefreshSources.addEventListener('click', refreshCaptureSources);
  el.btnRefreshProcesses.addEventListener('click', refreshAudioOptions);
  el.toggleSystemAudio.addEventListener('change', updateAudioModeVisibility);
  el.audioModeSelect.addEventListener('change', updateAudioModeVisibility);

  el.toggleMicLocked.addEventListener('change', () => {
    const locked = el.toggleMicLocked.checked;
    el.toggleMicEnabled.disabled = locked;
    if (locked) el.toggleMicEnabled.checked = false;
  });

  el.modeBtnPublic.addEventListener('click', () => { state.modalStreamMode = 'public'; updateModalModeUI(); });
  el.modeBtnPrivate.addEventListener('click', () => { state.modalStreamMode = 'private'; updateModalModeUI(); });
  el.btnSelectAllPrivate.addEventListener('click', () => {
    state.modalSelectedFriendIds = new Set(Array.from(state.friends.keys()));
    renderPrivateChecklistInModal();
    updateModalModeUI();
  });
  el.btnClearAllPrivate.addEventListener('click', () => {
    state.modalSelectedFriendIds.clear();
    renderPrivateChecklistInModal();
    updateModalModeUI();
  });
  el.btnStartBroadcastConfirm.addEventListener('click', confirmAndStartBroadcast);

  // Controles ao vivo
  el.btnToggleLiveSysAudio.addEventListener('click', () => {
    state.systemAudioEnabled = !state.systemAudioEnabled;
    rtc.setSystemAudioEnabled(state.systemAudioEnabled);
    signaling.send({ type: 'update_stream_access', hasSystemAudio: state.systemAudioEnabled });
    renderOwnBroadcastBanner();
  });

  const toggleHardMicLock = async () => {
    state.micLocked = !state.micLocked;
    if (state.micLocked) state.micEnabled = false;
    else if (state.ownStream) state.micEnabled = true;
    if (state.ownStream) {
      await rtc.setMicState({ enabled: state.micEnabled, locked: state.micLocked });
      signaling.send({ type: 'update_stream_access', hasMic: state.micEnabled, micLocked: state.micLocked });
    }
    renderMicLockIndicators();
    showToast(state.micLocked ? 'Microfone bloqueado fisicamente.' : 'Microfone desbloqueado.', state.micLocked ? 'info' : 'warn');
  };
  el.btnQuickMicLock.addEventListener('click', toggleHardMicLock);
  el.dockBtnMicLock.addEventListener('click', toggleHardMicLock);
  el.btnToggleLiveMicLock.addEventListener('click', toggleHardMicLock);

  el.btnEditLivePrivacy.addEventListener('click', openLivePrivacyEditor);
  el.liveModePublicBtn.addEventListener('click', () => { state.liveEditMode = 'public'; renderLivePrivacyEditor(); });
  el.liveModePrivateBtn.addEventListener('click', () => { state.liveEditMode = 'private'; renderLivePrivacyEditor(); });
  el.btnApplyLivePrivacy.addEventListener('click', () => {
    if (state.liveEditMode === 'private' && state.liveEditAllowedIds.size === 0) {
      showToast('Selecione pelo menos 1 amigo no Modo Privado.', 'warn');
      return;
    }
    signaling.send({
      type: 'update_stream_access',
      mode: state.liveEditMode,
      allowedIds: Array.from(state.liveEditAllowedIds)
    });
    closeModal(el.editPrivacyModal);
  });

  // Player embutido + Hot-Swap manual
  el.btnHotSwapNow.addEventListener('click', () => {
    const started = rtc.triggerSeamlessHotSwap('MANUAL_PLAYER');
    if (started) showToast('Renovando conexão em paralelo sem tela preta...', 'info');
  });

  el.btnMuteRemote.addEventListener('click', () => {
    el.remoteVideo.muted = !el.remoteVideo.muted;
    el.btnMuteRemote.textContent = el.remoteVideo.muted ? '🔇' : '🔊';
  });
  el.remoteVolumeSlider.addEventListener('input', () => {
    el.remoteVideo.volume = Number(el.remoteVolumeSlider.value);
    if (el.remoteVideo.volume > 0 && el.remoteVideo.muted) {
      el.remoteVideo.muted = false;
      el.btnMuteRemote.textContent = '🔊';
    }
  });
  el.btnStopWatching.addEventListener('click', stopWatchingFriend);
  el.btnPopoutCurrent.addEventListener('click', () => {
    const f = state.friends.get(state.watchingFriendId);
    if (f) openFriendInPopout(f);
  });
  let fsHideControlsTimer = null;
  const isPlayerInFullscreen = () => (
    document.fullscreenElement === el.videoFrame ||
    el.videoFrame.classList.contains('pseudo-fullscreen')
  );

  const syncFullscreenUi = () => {
    const active = isPlayerInFullscreen();
    el.btnFullscreen.textContent = active ? '✕ Sair da Tela Cheia' : '⛶ Tela Cheia';
    el.btnFullscreen.title = active ? 'Sair da tela cheia (ESC)' : 'Tela cheia (ou duplo clique no vídeo)';
    if (!active) {
      clearTimeout(fsHideControlsTimer);
      el.videoFrame.classList.remove('fs-controls-visible');
    } else {
      el.videoFrame.classList.add('fs-controls-visible');
      clearTimeout(fsHideControlsTimer);
      fsHideControlsTimer = setTimeout(() => {
        el.videoFrame.classList.remove('fs-controls-visible');
      }, 2600);
    }
  };

  const togglePlayerFullscreen = async () => {
    if (isPlayerInFullscreen()) {
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      if (el.videoFrame.classList.contains('pseudo-fullscreen')) {
        el.videoFrame.classList.remove('pseudo-fullscreen', 'fs-controls-visible');
        await window.ninjaAPI.toggleFullscreenWindow?.(false).catch(() => {});
      }
      syncFullscreenUi();
      return;
    }

    try {
      await el.videoFrame.requestFullscreen();
      syncFullscreenUi();
    } catch (err) {
      diagnostics.recordEvent('warn', 'FULLSCREEN_DOM_FALLBACK', { error: err?.message || String(err) });
      el.videoFrame.classList.add('pseudo-fullscreen');
      await window.ninjaAPI.toggleFullscreenWindow?.(true).catch(() => {});
      syncFullscreenUi();
    }
  };

  el.btnFullscreen.addEventListener('click', togglePlayerFullscreen);
  el.remoteVideo.addEventListener('dblclick', () => {
    if (state.watchingFriendId) togglePlayerFullscreen();
  });
  el.videoFrame.addEventListener('mousemove', () => {
    if (!isPlayerInFullscreen()) return;
    el.videoFrame.classList.add('fs-controls-visible');
    clearTimeout(fsHideControlsTimer);
    fsHideControlsTimer = setTimeout(() => {
      el.videoFrame.classList.remove('fs-controls-visible');
    }, 2600);
  });
  document.addEventListener('fullscreenchange', syncFullscreenUi);
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && el.videoFrame.classList.contains('pseudo-fullscreen')) {
      togglePlayerFullscreen();
    }
  });

  // Diagnóstico
  const telemetry = document.getElementById('autoTelemetryEnabled');
  telemetry.addEventListener('change', async () => {
    telemetry.disabled = true;
    try {
      state.profile = await window.ninjaAPI.updateProfile({ autoTelemetryEnabled: telemetry.checked });
    } catch (err) {
      const warning = telemetry.checked ? '' : ' Envios suspensos nesta execução. Tente novamente antes de sair.';
      showToast('Preferência não salva: ' + err.message + warning, 'error');
    } finally {
      syncTelemetry();
      telemetry.disabled = false;
    }
  });
  const openDiag = () => {
    syncTelemetry();
    renderDiagnosticsModal();
    openModal(el.diagnosticsModal);
  };
  el.btnToggleTelemetryPanel.addEventListener('click', () => {
    state.telemetryPanelPinned = !state.telemetryPanelPinned;
    const active = Boolean(state.watchingFriendId || state.ownStream);
    el.liveTelemetryPanel.classList.toggle('hidden', !active || !state.telemetryPanelPinned);
    if (!active) {
      showToast('O painel de telemetria abre automaticamente quando há transmissão ativa.', 'info');
    }
  });

  el.btnDiagnosticsTop.addEventListener('click', openDiag);
  el.dockBtnDiagnostics.addEventListener('click', openDiag);

  el.btnOpenLogsFolder.addEventListener('click', () => window.ninjaAPI.openLogsFolder());
  el.btnCopyDiagSummary.addEventListener('click', async () => {
    const text = diagnostics.buildTextSummary({
      displayName: state.profile?.displayName,
      layoutMode: state.profile?.layoutMode
    });
    await window.ninjaAPI.copyToClipboard(text);
    showToast('Resumo de diagnóstico copiado! Pode colar direto no chat.', 'success');
  });
  el.btnExportDiagJson.addEventListener('click', async () => {
    const report = diagnostics.buildFullReport({
      displayName: state.profile?.displayName,
      layoutMode: state.profile?.layoutMode,
      serverUrl: state.profile?.serverUrl
    });
    const res = await window.ninjaAPI.exportDiagnosticReport(report);
    if (res.ok) showToast('Relatório JSON salvo com sucesso!', 'success');
  });

  // Onboarding
  el.btnSaveOnboarding.addEventListener('click', async () => {
    const name = el.onboardingNameInput.value.trim();
    const serverUrl = el.onboardingServerInput.value.trim() || 'wss://telazero-server.caslu-apps.workers.dev';
    if (!name) {
      showToast('Digite um apelido para continuar.', 'warn');
      return;
    }
    state.profile = await window.ninjaAPI.updateProfile({ displayName: name, serverUrl });
    closeModal(el.onboardingModal);
    renderSelfProfile();
    connectToSignaling();
  });

  // Configurações
  const openSettings = async () => {
    el.settingsNameInput.value = state.profile?.displayName || '';
    el.settingsServerInput.value = state.profile?.serverUrl || 'wss://telazero-server.caslu-apps.workers.dev';
    el.minimizeToTray.checked = state.profile?.minimizeToTray === true;
    el.settingsAutoRecovery.checked = state.profile?.recoveryPrefs?.autoRecoveryEnabled ?? true;
    el.settingsPreventiveRefresh.value = String(state.profile?.recoveryPrefs?.preventiveRefreshMinutes ?? 0);
    if (el.settingsCaptureEngine) {
      const validEngines = ['wgc-v45', 'compat', 'dxgi-legacy'];
      const savedEng = state.profile?.recoveryPrefs?.captureEngine;
      el.settingsCaptureEngine.value = validEngines.includes(savedEng) ? savedEng : (state.activeCaptureEngine || 'wgc-v45');
      el.settingsCaptureEngineHint.textContent = `Motor ativo nesta sessão: ${(state.activeCaptureEngine || 'wgc-v45').toUpperCase()}. Trocar aplica novas flags do Chromium e reinicia o app.`;
    }

    const helper = await window.ninjaAPI.getAudioHelperInfo();
    el.settingsWasapiStatus.innerHTML = helper.available
      ? '✅ <strong>Helper WASAPI compilado e pronto</strong> (exclusão nativa de Discord/apps de call disponível).'
      : '⚠️ <strong>Ainda não compilado</strong>. Execute <code>npm.cmd run build:audio-helper</code> no Windows para ativar a exclusão nativa de áudio de apps de call.';
    await refreshHostServerUI();
    openModal(el.settingsModal);
  };
  el.btnOpenSettings.addEventListener('click', openSettings);
  el.btnSettingsTop.addEventListener('click', openSettings);
  if (el.hostTopPill) el.hostTopPill.addEventListener('click', openSettings);

  async function refreshHostServerUI() {
    if (!window.ninjaAPI?.getHostServerStatus) return;
    try {
      const st = await window.ninjaAPI.getHostServerStatus();
      if (el.hostTopPill) {
        el.hostTopPill.classList.toggle('hidden', !st.running);
        el.hostTopPill.textContent = `HOST :${st.port}`;
        el.hostTopPill.title = `Servidor TelaZero ativo na porta ${st.port}. Clique para ver os endereços.`;
      }
      if (!el.hostServerStatusText || !el.btnToggleHostServer) return;
      if (st.running) {
        el.hostServerStatusText.innerHTML =
          `🟢 <strong>Servidor ativo na porta ${st.port}</strong> (${st.onlineUsers || 0} online). O vídeo continua P2P direto entre os PCs.`;
        el.btnToggleHostServer.textContent = 'Parar Servidor';
        el.btnToggleHostServer.classList.remove('btn-primary');
        el.btnToggleHostServer.classList.add('btn-danger');
        if (el.hostServerPortInput) {
          el.hostServerPortInput.value = String(st.port);
          el.hostServerPortInput.disabled = true;
        }
        if (el.hostServerShareBox) el.hostServerShareBox.classList.remove('hidden');
        if (el.hostLanUrlText) el.hostLanUrlText.textContent = (st.lanUrls && st.lanUrls[0]) || st.localUrl;
        if (el.hostTunnelCmdText) el.hostTunnelCmdText.textContent = st.tunnelCommand;
      } else {
        el.hostServerStatusText.textContent =
          'Servidor embutido parado. Ative para hospedar seus amigos direto deste PC (o vídeo continua P2P).';
        el.btnToggleHostServer.textContent = 'Iniciar Servidor neste PC';
        el.btnToggleHostServer.classList.remove('btn-danger');
        el.btnToggleHostServer.classList.add('btn-primary');
        if (el.hostServerPortInput) el.hostServerPortInput.disabled = false;
        if (el.hostServerShareBox) el.hostServerShareBox.classList.add('hidden');
      }
    } catch { /* ignore */ }
  }

  if (el.btnToggleHostServer) {
    el.btnToggleHostServer.addEventListener('click', async () => {
      const current = await window.ninjaAPI.getHostServerStatus();
      if (current.running) {
        await window.ninjaAPI.stopHostServer();
        showToast('Servidor local encerrado.', 'info');
      } else {
        const port = Number(el.hostServerPortInput?.value || 8787);
        const res = await window.ninjaAPI.startHostServer({ port });
        if (!res.ok) {
          showToast(res.error || 'Não foi possível iniciar o servidor local.', 'warn');
        } else {
          const localUrl = res.localUrl || `ws://127.0.0.1:${res.port}`;
          el.settingsServerInput.value = localUrl;
          state.profile = await window.ninjaAPI.updateProfile({ serverUrl: localUrl });
          connectToSignaling();
          showToast(`Modo Host ativo na porta ${res.port}!`, 'success');
        }
      }
      await refreshHostServerUI();
    });
  }

  if (el.btnCopyHostLan) {
    el.btnCopyHostLan.addEventListener('click', async () => {
      const txt = el.hostLanUrlText?.textContent?.trim();
      if (!txt) return;
      await window.ninjaAPI.copyToClipboard(txt);
      showToast('Endereço LAN copiado!', 'success');
    });
  }

  if (el.btnCopyHostTunnel) {
    el.btnCopyHostTunnel.addEventListener('click', async () => {
      const txt = el.hostTunnelCmdText?.textContent?.trim();
      if (!txt) return;
      await window.ninjaAPI.copyToClipboard(txt);
      showToast('Comando de túnel copiado!', 'success');
    });
  }

  refreshHostServerUI();

  el.btnExportProfile?.addEventListener('click', async () => {
    const res = await window.ninjaAPI.exportProfile();
    if (res?.ok) showToast('Backup do perfil salvo com sucesso!', 'success');
  });

  el.btnImportProfile?.addEventListener('click', async () => {
    const res = await window.ninjaAPI.importProfile();
    if (res?.canceled) return;
    if (!res?.ok) {
      showToast(res?.error || 'Falha ao importar backup do perfil.', 'error');
      return;
    }
    state.profile = res.profile;
    renderSelfProfile();
    connectToSignaling();
    closeModal(el.settingsModal);
    showToast(`Perfil ${state.profile.displayName} (#${state.profile.friendCode}) restaurado!`, 'success');
  });

  el.btnSaveSettings.addEventListener('click', async () => {
    const displayName = el.settingsNameInput.value.trim();
    const serverUrl = el.settingsServerInput.value.trim() || 'wss://telazero-server.caslu-apps.workers.dev';
    const autoRecoveryEnabled = el.settingsAutoRecovery.checked;
    const preventiveRefreshMinutes = Number(el.settingsPreventiveRefresh.value || 0);
    const captureEngine = el.settingsCaptureEngine ? el.settingsCaptureEngine.value : 'wgc-v45';

    if (!displayName) {
      showToast('O apelido não pode ficar vazio.', 'warn');
      return;
    }

    const serverChanged = serverUrl !== state.profile.serverUrl;
    const engineChanged = captureEngine !== state.activeCaptureEngine;
    state.profile = await window.ninjaAPI.updateProfile({
      displayName,
      serverUrl,
      minimizeToTray: el.minimizeToTray.checked,
      recoveryPrefs: { autoRecoveryEnabled, preventiveRefreshMinutes, captureEngine }
    });

    rtc.setRecoveryConfig({ autoRecoveryEnabled, preventiveRefreshMinutes });
    renderSelfProfile();
    closeModal(el.settingsModal);

    if (engineChanged) {
      showToast(`Motor alterado para ${captureEngine.toUpperCase()}. Reiniciando para aplicar flags...`, 'info');
      setTimeout(() => window.ninjaAPI.relaunchApp(), 900);
      return;
    }

    if (serverChanged) connectToSignaling();
    else signaling.send({ type: 'update_profile', displayName });
    showToast('Configurações salvas!', 'success');
  });
}

function connectToSignaling() {
  if (!state.profile || !state.profile.displayName) return;
  signaling.connectMain(state.profile.serverUrl, {
    userId: state.profile.userId,
    displayName: state.profile.displayName,
    friendCode: state.profile.friendCode,
    avatarColor: state.profile.avatarColor,
    friends: state.profile.friends || []
  });
}

function syncTelemetry() {
  const telemetry = document.getElementById('autoTelemetryEnabled');
  const status = document.getElementById('telemetryStatus');
  telemetry.checked = state.profile?.autoTelemetryEnabled === true;
  status.classList.toggle('enabled', telemetry.checked);
  status.textContent = telemetry.checked ? 'Relatórios automáticos ativados' : 'Relatórios automáticos desativados';
}

async function showTelemetryNotice() {
  if (state.profile.telemetryNoticeSeen) return;
  const dialog = document.getElementById('telemetryNotice');
  const enable = document.getElementById('noticeEnable');
  const disable = document.getElementById('noticeDisable');
  const error = document.getElementById('noticeError');
  const previous = state.profile.autoTelemetryEnabled;
  document.getElementById('noticePrevious').hidden = previous;
  dialog.oncancel = event => event.preventDefault();
  dialog.showModal();
  (previous ? enable : disable).focus();
  await new Promise(resolve => {
    async function choose(enabled) {
      enable.disabled = disable.disabled = true;
      error.hidden = true;
      try {
        state.profile = await window.ninjaAPI.saveTelemetryChoice(enabled);
        syncTelemetry();
        dialog.close();
        resolve();
      } catch (err) {
        error.textContent = 'Não foi possível salvar sua escolha. Tente novamente. ' + err.message;
        error.hidden = false;
        enable.disabled = disable.disabled = false;
        (enabled ? enable : disable).focus();
      }
    }
    enable.onclick = () => choose(true);
    disable.onclick = () => choose(false);
  });
}

async function bootstrap() {
  bindNetworkEvents();
  bindUiEvents();

  const appMeta = await window.ninjaAPI.getAppMeta();
  const appVersion = appMeta?.appVersion || '';
  if (appVersion) {
    state.appVersion = appVersion;
    diagnostics.appVersion = appVersion;
    document.querySelectorAll('[data-app-version]').forEach((el) => {
      el.textContent = `TelaZero ${appVersion}`;
    });
  }
  state.activeCaptureEngine = appMeta?.captureEngine || 'wgc-v45';
  state.profile = await window.ninjaAPI.getProfile();
  // A janela pode abrir com 350 px antes da decisão do aviso inicial.
  if (state.profile.layoutMode === 'compact') {
    document.body.classList.replace('layout-sidebar', 'layout-compact');
  }
  await showTelemetryNotice();
  syncTelemetry();
  state.selectedProfile = state.profile.audioPrefs?.streamProfile || 'gaming';
  state.micLocked = state.profile.audioPrefs?.micLocked ?? true;
  state.micEnabled = false;
  state.systemAudioEnabled = state.profile.audioPrefs?.systemAudioEnabled ?? true;

  rtc.setRecoveryConfig({
    autoRecoveryEnabled: state.profile.recoveryPrefs?.autoRecoveryEnabled ?? true,
    preventiveRefreshMinutes: state.profile.recoveryPrefs?.preventiveRefreshMinutes ?? 0,
    preferredCodec: normalizeVideoCodec(state.profile.audioPrefs?.preferredCodec)
  });

  await setLayoutMode(state.profile.layoutMode || 'sidebar', false);
  renderSelfProfile();
  renderFriends();

  if (!state.profile.displayName) {
    el.onboardingServerInput.value = state.profile.serverUrl || 'wss://telazero-server.caslu-apps.workers.dev';
    openModal(el.onboardingModal);
    el.onboardingNameInput.focus();
  } else {
    connectToSignaling();
  }
}

bootstrap();
