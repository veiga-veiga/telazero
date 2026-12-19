'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ninjaAPI', {
  // Perfil local (sem login)
  saveTelemetryChoice: enabled => ipcRenderer.invoke('profile:telemetry-choice', enabled),
  getProfile: () => ipcRenderer.invoke('profile:get'),
  // A preferência da bandeja é salva junto às demais configurações.
  updateProfile: (patch) => {
    if (patch.minimizeToTray !== undefined && typeof patch.minimizeToTray !== 'boolean') {
      return Promise.reject(new TypeError('Preferência de bandeja inválida.'));
    }
    return ipcRenderer.invoke('profile:update', patch);
  },
  upsertLocalFriend: (friend) => ipcRenderer.invoke('profile:upsert-friend', friend),
  removeLocalFriend: (friendUserId) => ipcRenderer.invoke('profile:remove-friend', friendUserId),
  exportProfile: () => ipcRenderer.invoke('profile:export'),
  importProfile: () => ipcRenderer.invoke('profile:import'),

  // Captura separada: { screens: [...], windows: [...] }
  getDesktopSources: () => ipcRenderer.invoke('capture:get-sources'),
  prepareDisplayCapture: (config) => ipcRenderer.invoke('capture:prepare', config),

  // Exclusão de áudio de apps de call (WASAPI Process Loopback Windows)
  getAudioHelperInfo: () => ipcRenderer.invoke('audio:helper-info'),
  listRunningApps: () => ipcRenderer.invoke('audio:list-apps'),
  startWasapiLoopback: (opts) => ipcRenderer.invoke('audio:wasapi-start', opts),
  stopWasapiLoopback: () => ipcRenderer.invoke('audio:wasapi-stop'),
  onWasapiPcmChunk: (cb) => {
    const listener = (_event, uint8Array) => cb(uint8Array);
    ipcRenderer.on('audio:wasapi-pcm', listener);
    return () => ipcRenderer.removeListener('audio:wasapi-pcm', listener);
  },
  onWasapiStatus: (cb) => {
    const listener = (_event, status) => cb(status);
    ipcRenderer.on('audio:wasapi-status', listener);
    return () => ipcRenderer.removeListener('audio:wasapi-status', listener);
  },

  // Diagnóstico e Relatório de Erros/Performance
  appendDiagnosticLog: (entry) => ipcRenderer.invoke('diag:append', entry),
  exportDiagnosticReport: (reportObj) => ipcRenderer.invoke('diag:export', reportObj),
  submitAutoDiagnostic: (kind, sample) => ipcRenderer.send('diag:auto', kind, sample),
  openLogsFolder: () => ipcRenderer.invoke('diag:open-folder'),

  // Layouts e janela destacável (Modo Compacto / Pop-out)
  applyWindowMode: (mode) => ipcRenderer.invoke('window:set-mode', mode),
  openPopoutPlayer: (params) => ipcRenderer.invoke('window:open-popout', params),
  toggleAlwaysOnTop: (flag) => ipcRenderer.invoke('window:toggle-pin', flag),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  toggleFullscreenWindow: (forceState) => ipcRenderer.invoke('window:toggle-fullscreen', forceState),
  closeWindow: () => ipcRenderer.invoke('window:close'),

  // Modo Host: servidor de sinalização embutido neste PC
  getHostServerStatus: () => ipcRenderer.invoke('host-server:status'),
  startHostServer: (opts) => ipcRenderer.invoke('host-server:start', opts),
  stopHostServer: () => ipcRenderer.invoke('host-server:stop'),

  // Utilidades e reinício para troca de motor de captura (WGC / DXGI)
  copyToClipboard: (text) => ipcRenderer.invoke('util:copy', text),
  getAppMeta: () => ipcRenderer.invoke('util:meta'),
  relaunchApp: () => ipcRenderer.invoke('util:relaunch')
});

contextBridge.exposeInMainWorld('updates', {
  check: () => ipcRenderer.invoke('updater:check'),
  download: () => ipcRenderer.invoke('updater:download'),
  install: () => ipcRenderer.invoke('updater:install'),
  openRelease: () => ipcRenderer.invoke('updater:open-release'),
  onStatus: callback => {
    const listener = (_, status) => callback(status);
    ipcRenderer.on('updater:status', listener);
    return () => ipcRenderer.removeListener('updater:status', listener);
  }
});
