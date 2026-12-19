'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const {
  app,
  BrowserWindow, Tray, Menu,
  ipcMain,
  desktopCapturer,
  session,
  clipboard,
  screen,
  dialog,
  shell
} = require('electron');

const { IdentityStore, DEFAULT_CLOUD_SERVER_URL } = require('./identityStore');
const { AudioProcessHelper } = require('./audioProcessHelper');
const { createSignalingServer } = require('../server/index');
const { AutoTelemetry } = require('./autoTelemetry');

function parseCliArgs(argv) {
  const args = {};
  for (const raw of argv) {
    if (!raw.startsWith('--')) continue;
    const eq = raw.indexOf('=');
    if (eq > 2) args[raw.slice(2, eq)] = raw.slice(eq + 1);
    else args[raw.slice(2)] = true;
  }
  return args;
}

const cliArgs = parseCliArgs(process.argv.slice(1));

const appDataDir = app.getPath('appData');
let legacyDirs;
let profileDir = path.join(appDataDir, 'telazero');
if (cliArgs.profile) {
  const safeProfile = String(cliArgs.profile).replace(/[^a-zA-Z0-9_-]/g, '_');
  profileDir = path.join(appDataDir, 'TelaZero-Profiles', safeProfile);
}
fs.mkdirSync(profileDir, { recursive: true });
app.setPath('userData', profileDir);

// Migrar antes de escolher as flags de captura da primeira execução.
const explicitServer = cliArgs.server || process.env.TELAZERO_SERVER || '';
const identityStore = new IdentityStore(profileDir, {
  autoName: cliArgs.autoname || '',
  explicitServerUrl: Boolean(explicitServer),
  serverUrl: explicitServer || DEFAULT_CLOUD_SERVER_URL
});

const VALID_CAPTURE_ENGINES = new Set(['wgc-v45', 'compat', 'dxgi-legacy']);

function readPreferredCaptureEngine() {
  if (VALID_CAPTURE_ENGINES.has(cliArgs['capture-engine'])) {
    return cliArgs['capture-engine'];
  }
  const saved = identityStore.getProfile().recoveryPrefs.captureEngine;
  return VALID_CAPTURE_ENGINES.has(saved) ? saved : 'wgc-v45';
}

const ACTIVE_CAPTURE_ENGINE = readPreferredCaptureEngine();

// ===== Flags Chromium v3.2 (Electron 45 / Chromium 156 — WGC Nativo Win11 24H2/26H2) =====
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-ipc-flooding-protection');

if (ACTIVE_CAPTURE_ENGINE !== 'compat') {
  // Aceleração por hardware (GPU NVENC/AMF/QuickSync + decodificação HW no receptor)
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
  app.commandLine.appendSwitch('enable-gpu-rasterization');
  app.commandLine.appendSwitch('enable-accelerated-video-decode');
  app.commandLine.appendSwitch('enable-accelerated-video-encode');
}

if (process.platform === 'win32') {
  if (ACTIVE_CAPTURE_ENGINE === 'wgc-v45') {
    // Mantém o WGC nativo do Chromium 156 (padrão no Win11 24H2/26H2, sem falha de 500ms do DXGI)
    // e desativa o throttle 0Hz/oclusão para manter 60/120 FPS contínuos.
    app.commandLine.appendSwitch(
      'disable-features',
      'CalculateNativeWinOcclusion,AllowWgcScreenZeroHz,AllowWgcWindowZeroHz'
    );
  } else if (ACTIVE_CAPTURE_ENGINE === 'dxgi-legacy') {
    // Fallback manual opcional para DXGI Desktop Duplication caso WGC apresente problema em hardware antigo
    app.commandLine.appendSwitch(
      'disable-features',
      'CalculateNativeWinOcclusion,AllowWgcScreenCapturer,WebRtcAllowWgcScreenCapturer,AllowWgcCapturerFallback'
    );
  }
  // Em 'compat': mantém 100% dos padrões limpos do Chromium 156 sem sobrescrever features.
} else {
  app.commandLine.appendSwitch('enable-features', 'WebRTCPipeWireCapturer');
}

const PROJECT_ROOT = path.resolve(__dirname, '..');
const PKG_VERSION = require(path.join(PROJECT_ROOT, 'package.json')).version || '1.3.0';
let mainWindow = null;
const popoutWindows = new Map();

let audioHelper = null;
let logsDir = null;
let currentLogFile = null;
let autoTelemetry = null;
let telemetrySuspended = false;
let checkpointTimer;
function syncCheckpoints() {
  if (quitting || !autoTelemetry.enabled()) {
    clearInterval(checkpointTimer);
    checkpointTimer = null;
  } else if (!checkpointTimer) {
    checkpointTimer = setInterval(() => void autoTelemetry.send(), 600000);
  }
}

let tray = null;
function restoreMain() {
  if (!mainWindow || mainWindow.isDestroyed() || quitting) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function syncTray(enabled) {
  if (!enabled || quitting) {
    if (tray && !quitting && !mainWindow?.isVisible()) restoreMain();
    tray?.destroy();
    tray = null;
    return;
  }
  if (tray) return;
  try {
    tray = new Tray(path.join(__dirname, 'tray.png'));
    tray.setToolTip('TelaZero');
    tray.on('click', restoreMain);
    tray.on('double-click', restoreMain);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Abrir TelaZero', click: restoreMain },
      { label: 'Sair do TelaZero', click: () => app.quit() }
    ]));
  } catch (err) {
    tray?.destroy();
    tray = null;
    console.warn('Bandeja indisponível', err);
  }
}

function hideToTray(event) {
  if (quitting || !tray) return;
  event.preventDefault();
  mainWindow.hide();
}

let pendingCaptureConfig = {
  sourceId: null,
  captureSystemLoopback: false
};

function initLogsDir() {
  logsDir = path.join(app.getPath('userData'), 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const day = new Date().toISOString().slice(0, 10);
  currentLogFile = path.join(logsDir, `telazero-${day}.jsonl`);
}

function writeLogLine(entry) {
  if (!currentLogFile) return;
  try {
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      ...entry
    }) + '\n';
    fs.appendFileSync(currentLogFile, line, 'utf8');
  } catch {
    // evita crash por disco cheio ou lock
  }
}

let updater;
function registerUpdater() {
  const index = require('node:url').pathToFileURL(path.join(PROJECT_ROOT, 'renderer', 'index.html')).href;
  updater = require('./updater').createUpdater({
    app, shell,
    notify: status => {
      const contents = mainWindow?.webContents;
      if (contents && !contents.isDestroyed() && contents.getURL() === index) {
        contents.send('updater:status', status);
      }
    }
  });
  const actions = {
    check: () => updater.check(true),
    download: updater.download,
    install: updater.install,
    'open-release': updater.openRelease
  };
  for (const [name, action] of Object.entries(actions)) {
    ipcMain.handle('updater:' + name, event => {
      if (event.sender !== mainWindow?.webContents || !event.senderFrame ||
          event.senderFrame !== event.sender.mainFrame || event.senderFrame.url !== index) {
        throw new Error('Origem inválida.');
      }
      return action();
    });
  }
  updater.startPeriodicChecks(30 * 60 * 1000);
}

function createMainWindow() {
  const profile = identityStore.getProfile();
  const isCompact = profile.layoutMode === 'compact';

  mainWindow = new BrowserWindow({
    width: isCompact ? 350 : 1280,
    height: isCompact ? 720 : 800,
    minWidth: isCompact ? 320 : 960,
    minHeight: 580,
    frame: false,
    fullscreenable: true,
    backgroundColor: '#0b0e14',
    title: profile.displayName ? `TelaZero — ${profile.displayName}` : 'TelaZero',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false // impede o Chromium de derrubar o FPS ao perder foco
    }
  });

  syncTray(identityStore.getProfile().minimizeToTray);
  mainWindow.on('minimize', hideToTray);
  mainWindow.on('close', hideToTray);
  mainWindow.webContents.on('did-finish-load', () => {
    const contents = mainWindow?.webContents;
    if (contents?.getURL() !== require('node:url').pathToFileURL(path.join(PROJECT_ROOT, 'renderer', 'index.html')).href) return;
    const state = updater.snapshot();
    if (state.phase === 'idle') void updater.check();
    else contents.send('updater:status', state);
  });
  mainWindow.loadFile(path.join(PROJECT_ROOT, 'renderer', 'index.html'));

  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    writeLogLine({ level: 'error', event: 'RENDERER_CRASH', details });
  });

  mainWindow.on('unresponsive', () => {
    writeLogLine({ level: 'warn', event: 'WINDOW_UNRESPONSIVE' });
  });

  mainWindow.on('closed', () => {
    audioHelper.stopLoopback();
    for (const win of popoutWindows.values()) {
      if (!win.isDestroyed()) win.close();
    }
    popoutWindows.clear();
    mainWindow = null;
    syncTray(false);
  });
}

function openPopoutWindow(params) {
  const key = params.broadcasterId;
  if (popoutWindows.has(key)) {
    const existing = popoutWindows.get(key);
    if (!existing.isDestroyed()) {
      existing.focus();
      return { ok: true, reused: true };
    }
  }

  const win = new BrowserWindow({
    width: 960,
    height: 560,
    minWidth: 420,
    minHeight: 260,
    frame: false,
    fullscreenable: true,
    backgroundColor: '#05070b',
    alwaysOnTop: Boolean(params.alwaysOnTop),
    title: `Assistindo ${params.broadcasterName || 'Amigo'} — TelaZero`,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false
    }
  });

  const query = new URLSearchParams({
    serverUrl: params.serverUrl || '',
    userId: params.userId || '',
    sessionToken: params.sessionToken || '',
    broadcasterId: params.broadcasterId || '',
    broadcasterName: params.broadcasterName || '',
    streamId: params.streamId || '',
    sourceLabel: params.sourceLabel || '',
    quality: params.quality || '1080p60',
    mode: params.mode || 'public'
  });

  win.loadFile(path.join(PROJECT_ROOT, 'renderer', 'player.html'), {
    search: query.toString()
  });

  popoutWindows.set(key, win);
  win.on('closed', () => {
    popoutWindows.delete(key);
  });

  return { ok: true, reused: false };
}

function setupMediaHandlers() {
  const sess = session.defaultSession;

  const ALLOWED_PERMISSIONS = [
    'media',
    'display-capture',
    'audioCapture',
    'mediaKeySystem',
    'fullscreen',
    'pointerLock'
  ];

  sess.setPermissionCheckHandler((_webContents, permission) => {
    return ALLOWED_PERMISSIONS.includes(permission);
  });

  sess.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(ALLOWED_PERMISSIONS.includes(permission));
  });

  sess.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        thumbnailSize: { width: 1, height: 1 }
      });

      const chosen =
        sources.find((s) => s.id === pendingCaptureConfig.sourceId) ||
        sources.find((s) => s.id.startsWith('screen:')) ||
        sources[0];

      if (!chosen) {
        callback({});
        return;
      }

      if (pendingCaptureConfig.captureSystemLoopback) {
        callback({ video: chosen, audio: 'loopback' });
      } else {
        callback({ video: chosen });
      }
    } catch (err) {
      writeLogLine({ level: 'error', event: 'DISPLAY_MEDIA_HANDLER_ERROR', error: err.message });
      callback({});
    }
  });
}

function registerIpcHandlers() {
  ipcMain.handle('profile:get', () => identityStore.getProfile());
  ipcMain.handle('profile:telemetry-choice', (event, enabled) => {
    if (event.sender !== mainWindow?.webContents) throw new Error('Janela inválida.');
    if (identityStore.getProfile().telemetryNoticeSeen) return identityStore.getProfile();
    if (enabled === false) {
      telemetrySuspended = true;
      autoTelemetry.optOut();
    }
    const profile = identityStore.saveTelemetryChoice(enabled);
    telemetrySuspended = false;
    if (enabled) void autoTelemetry.restore();
    syncCheckpoints();
    return profile;
  });
  ipcMain.handle('profile:update', (_e, patch) => {
    if (patch.autoTelemetryEnabled === false) {
      telemetrySuspended = true;
      autoTelemetry.optOut();
      syncCheckpoints();
    }
    const updated = identityStore.updateProfile(patch);
    if (typeof patch.autoTelemetryEnabled === 'boolean') telemetrySuspended = false;
    syncTray(updated.minimizeToTray);
    autoTelemetry.syncOrigin();
    syncCheckpoints();
    if (mainWindow && updated.displayName) {
      mainWindow.setTitle(`TelaZero — ${updated.displayName}`);
    }
    return updated;
  });
  ipcMain.handle('profile:upsert-friend', (_e, friend) => identityStore.upsertFriend(friend));
  ipcMain.handle('profile:remove-friend', (_e, friendUserId) => identityStore.removeFriend(friendUserId));

  ipcMain.handle('profile:export', async () => {
    const backup = identityStore.exportBackup();
    const safeName = (backup.displayName || 'usuario').replace(/[^a-zA-Z0-9_-]/g, '_');
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Exportar Backup do Perfil TelaZero',
      defaultPath: path.join(app.getPath('documents'), `telazero-perfil-${safeName}.json`),
      filters: [{ name: 'Backup TelaZero (JSON)', extensions: ['json'] }]
    });
    if (canceled || !filePath) return { ok: false, canceled: true };
    fs.writeFileSync(filePath, JSON.stringify(backup, null, 2), 'utf8');
    return { ok: true, filePath };
  });

  ipcMain.handle('profile:import', async () => {
    const { canceled, filePaths } = await dialog.showOpenDialog(mainWindow, {
      title: 'Importar Backup do Perfil TelaZero',
      defaultPath: app.getPath('documents'),
      properties: ['openFile'],
      filters: [{ name: 'Backup TelaZero (JSON)', extensions: ['json'] }]
    });
    if (canceled || !filePaths || !filePaths[0]) return { ok: false, canceled: true };
    try {
      const parsed = JSON.parse(fs.readFileSync(filePaths[0], 'utf8'));
      const profile = identityStore.importBackup(parsed);
      return { ok: true, profile };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  /**
   * Retorna separadamente:
   * - screens: todas as telas físicas (Tela 1, Tela 2, Tela 3...) com resolução real e indicação de Principal
   * - windows: todos os aplicativos/janelas abertas com ícone e miniatura
   */
  ipcMain.handle('capture:get-sources', async () => {
    const [rawScreens, rawWindows] = await Promise.all([
      desktopCapturer.getSources({
        types: ['screen'],
        thumbnailSize: { width: 420, height: 236 }
      }),
      desktopCapturer.getSources({
        types: ['window'],
        thumbnailSize: { width: 320, height: 180 },
        fetchWindowIcons: true
      })
    ]);

    const displays = screen.getAllDisplays();
    const primaryDisplay = screen.getPrimaryDisplay();

    const screens = rawScreens.map((src, idx) => {
      const matchedDisplay =
        displays.find((d) => String(d.id) === String(src.display_id)) ||
        displays[idx] ||
        null;

      const isPrimary = matchedDisplay && primaryDisplay && matchedDisplay.id === primaryDisplay.id;
      const widthPx = matchedDisplay ? Math.round(matchedDisplay.size.width * (matchedDisplay.scaleFactor || 1)) : null;
      const heightPx = matchedDisplay ? Math.round(matchedDisplay.size.height * (matchedDisplay.scaleFactor || 1)) : null;
      const resText = widthPx && heightPx ? `${widthPx}x${heightPx}` : '';

      return {
        id: src.id,
        displayId: src.display_id || '',
        index: idx + 1,
        isPrimary: Boolean(isPrimary),
        resolution: resText,
        name: `Tela ${idx + 1}${isPrimary ? ' (Principal)' : ''}`,
        originalName: src.name,
        type: 'screen',
        thumbnailDataUrl: src.thumbnail ? src.thumbnail.toDataURL() : ''
      };
    });

    const windows = rawWindows
      .filter((s) => s.name && !s.name.startsWith('TelaZero'))
      .map((s) => ({
        id: s.id,
        name: s.name,
        type: 'window',
        thumbnailDataUrl: s.thumbnail ? s.thumbnail.toDataURL() : '',
        appIconDataUrl: s.appIcon && !s.appIcon.isEmpty() ? s.appIcon.toDataURL() : ''
      }));

    return { screens, windows };
  });

  ipcMain.handle('capture:prepare', (_e, config) => {
    pendingCaptureConfig = {
      sourceId: config.sourceId || null,
      captureSystemLoopback: Boolean(config.captureSystemLoopback)
    };
    return { ok: true };
  });

  // WASAPI Process Loopback
  ipcMain.handle('audio:helper-info', () => audioHelper.getHelperInfo());
  ipcMain.handle('audio:list-apps', () => audioHelper.listRunningApps());
  ipcMain.handle('audio:wasapi-start', (_e, opts) => {
    return audioHelper.startLoopback(
      opts,
      (chunk) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('audio:wasapi-pcm', new Uint8Array(chunk));
        }
      },
      (status) => {
        if (!quitting) autoTelemetry.record({
          event: 'WASAPI_STATUS', wasapiOk: !!status.ok, wasapiState: status.state,
          excludedTargetFound: status.mode === 'exclude' && status.state === 'running'
            ? true : status.excludedTargetFound,
          audioDeviceChanged: status.audioDeviceChanged,
          wasapiMode: status.mode, errorCode: status.errorCode, ts: new Date().toISOString()
        });
        writeLogLine({ level: status.ok ? 'info' : 'warn', event: 'WASAPI_STATUS', status });
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('audio:wasapi-status', status);
        }
      }
    );
  });
  ipcMain.handle('audio:wasapi-stop', () => {
    audioHelper.stopLoopback();
    return { ok: true };
  });

  // Diagnóstico e Relatórios
  ipcMain.handle('diag:append', (_e, entry) => {
    writeLogLine(entry);
    if (!quitting) {
      autoTelemetry.record({ ...entry, captureMode: ACTIVE_CAPTURE_ENGINE });
    }
    return { ok: true };
  });
  ipcMain.on('diag:auto', (_e, kind, sample) => {
    if (quitting || !autoTelemetry.enabled()) return;
    if (kind === 'stage' && _e.sender === mainWindow?.webContents) autoTelemetry.setStage(sample);
    if (kind === 'sample') autoTelemetry.record(sample, true);
  });

  ipcMain.handle('diag:export', async (_e, reportObj) => {
    const defaultName = `telazero-v${PKG_VERSION}-diagnostico-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json`;
    const enriched = {
      exportedAt: new Date().toISOString(),
      appVersion: PKG_VERSION,
      system: {
        platform: process.platform,
        release: os.release(),
        arch: process.arch,
        cpus: os.cpus()?.length || 0,
        cpuModel: os.cpus()?.[0]?.model || '',
        totalMemGB: Number((os.totalmem() / (1024 ** 3)).toFixed(1)),
        electronVersion: process.versions.electron,
        chromeVersion: process.versions.chrome,
        nodeVersion: process.versions.node
      },
      logFilePath: currentLogFile,
      ...reportObj
    };

    const result = await dialog.showSaveDialog(mainWindow, {
      title: `Exportar Relatório de Diagnóstico do TelaZero v${PKG_VERSION}`,
      defaultPath: path.join(app.getPath('desktop'), defaultName),
      filters: [{ name: 'Relatório JSON', extensions: ['json'] }]
    });

    if (result.canceled || !result.filePath) {
      return { ok: false, canceled: true };
    }

    fs.writeFileSync(result.filePath, JSON.stringify(enriched, null, 2), 'utf8');
    shell.showItemInFolder(result.filePath);
    return { ok: true, filePath: result.filePath };
  });

  ipcMain.handle('diag:open-folder', async () => {
    if (logsDir) await shell.openPath(logsDir);
    return { ok: true, logsDir };
  });

  // Modos de janela
  ipcMain.handle('window:set-mode', (_e, mode) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const display = screen.getDisplayNearestPoint(mainWindow.getBounds());
    const workArea = display.workArea;

    if (mode === 'compact') {
      if (mainWindow.isMaximized()) mainWindow.unmaximize();
      mainWindow.setMinimumSize(320, 560);
      const compactW = 350;
      const compactH = Math.min(720, workArea.height - 60);
      const x = workArea.x + workArea.width - compactW - 20;
      const y = workArea.y + Math.round((workArea.height - compactH) / 2);
      mainWindow.setBounds({ x, y, width: compactW, height: compactH }, true);
    } else {
      mainWindow.setMinimumSize(960, 620);
      const targetW = Math.min(1280, workArea.width - 40);
      const targetH = Math.min(800, workArea.height - 40);
      const x = workArea.x + Math.round((workArea.width - targetW) / 2);
      const y = workArea.y + Math.round((workArea.height - targetH) / 2);
      mainWindow.setBounds({ x, y, width: targetW, height: targetH }, true);
    }
    return { ok: true };
  });

  ipcMain.handle('window:open-popout', (_e, params) => openPopoutWindow(params));

  ipcMain.handle('window:toggle-pin', (event, flag) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return false;
    const next = typeof flag === 'boolean' ? flag : !win.isAlwaysOnTop();
    win.setAlwaysOnTop(next, 'floating');
    return next;
  });

  ipcMain.handle('window:minimize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.minimize();
  });

  ipcMain.handle('window:toggle-maximize', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });

  ipcMain.handle('window:toggle-fullscreen', (event, forceState) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win || win.isDestroyed()) return false;
    const next = typeof forceState === 'boolean' ? forceState : !win.isFullScreen();
    win.setFullScreen(next);
    return win.isFullScreen();
  });

  ipcMain.handle('window:close', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (win) win.close();
  });

  ipcMain.handle('util:copy', (_e, text) => {
    clipboard.writeText(String(text || ''));
    return true;
  });

  ipcMain.handle('util:meta', () => ({
    appVersion: PKG_VERSION,
    profileTag: cliArgs.profile || 'default',
    captureEngine: ACTIVE_CAPTURE_ENGINE,
    platform: process.platform,
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    logsDir
  }));

  // ===== Modo Host: Servidor de Presença & Sinalização embutido neste PC =====
  ipcMain.handle('host-server:status', () => getHostServerStatus());

  ipcMain.handle('host-server:start', async (_e, opts = {}) => {
    const port = Math.max(1024, Math.min(65535, Number(opts?.port) || 8787));
    if (embeddedHostServer) {
      return { ok: true, alreadyRunning: true, ...getHostServerStatus() };
    }
    try {
      const srv = createSignalingServer({ port, host: '0.0.0.0' });
      await srv.start();
      embeddedHostServer = srv;
      embeddedHostPort = port;
      writeLogLine({ level: 'info', event: 'HOST_SERVER_STARTED', port });
      return { ok: true, ...getHostServerStatus() };
    } catch (err) {
      const code = err?.code || 'ERR_HOST_START';
      const friendly = code === 'EADDRINUSE'
        ? `A porta ${port} já está em uso (outro servidor TelaZero ou demo já está ativo neste PC).`
        : `Falha ao iniciar servidor na porta ${port}: ${err?.message || err}`;
      writeLogLine({ level: 'warn', event: 'HOST_SERVER_START_FAILED', port, code, error: friendly });
      return { ok: false, code, error: friendly, ...getHostServerStatus() };
    }
  });

  ipcMain.handle('host-server:stop', async () => {
    if (!embeddedHostServer) {
      return { ok: true, ...getHostServerStatus() };
    }
    const srv = embeddedHostServer;
    embeddedHostServer = null;
    try {
      await srv.stop();
      writeLogLine({ level: 'info', event: 'HOST_SERVER_STOPPED', port: embeddedHostPort });
    } catch { /* ignore */ }
    return { ok: true, ...getHostServerStatus() };
  });

  ipcMain.handle('util:relaunch', () => {
    app.relaunch();
    app.quit();
    return true;
  });
}

let embeddedHostServer = null;
let embeddedHostPort = 8787;

function listLanIpv4Addresses() {
  const nets = os.networkInterfaces();
  const out = [];
  for (const ifaces of Object.values(nets)) {
    if (!Array.isArray(ifaces)) continue;
    for (const iface of ifaces) {
      if (iface && iface.family === 'IPv4' && !iface.internal && iface.address) {
        out.push(iface.address);
      }
    }
  }
  return out;
}

function getHostServerStatus() {
  const running = Boolean(embeddedHostServer);
  const status = embeddedHostServer ? embeddedHostServer.getStatus() : null;
  const port = status ? status.port : embeddedHostPort;
  const lanIps = listLanIpv4Addresses();
  return {
    running,
    port,
    onlineUsers: status ? status.onlineUsers : 0,
    localUrl: `ws://127.0.0.1:${port}`,
    lanUrls: lanIps.map((ip) => `ws://${ip}:${port}`),
    tunnelCommand: `cloudflared tunnel --url http://localhost:${port}`
  };
}

process.on('uncaughtException', (err) => {
  if (!quitting) autoTelemetry?.record({ event: 'JS_ERROR', errorName: err?.name, errorCode: err?.code, ts: new Date().toISOString() });
  writeLogLine({ level: 'error', event: 'MAIN_UNCAUGHT_EXCEPTION', error: err?.stack || String(err) });
});

process.on('unhandledRejection', (reason) => {
  if (!quitting) autoTelemetry?.record({ event: 'UNHANDLED_REJECTION', errorName: reason?.name, errorCode: reason?.code, ts: new Date().toISOString() });
  writeLogLine({ level: 'error', event: 'MAIN_UNHANDLED_REJECTION', error: String(reason) });
});

app.on('child-process-gone', (_e, details) => {
  writeLogLine({ level: 'error', event: 'CHILD_PROCESS_GONE', details });
});

app.whenReady().then(() => {
  initLogsDir();
  writeLogLine({
    level: 'info',
    event: 'APP_STARTED',
    version: PKG_VERSION,
    profile: cliArgs.profile || 'default',
    captureEngine: ACTIVE_CAPTURE_ENGINE,
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome
  });


  autoTelemetry = new AutoTelemetry({
    userData: app.getPath('userData'),
    getProfile: () => telemetrySuspended ? { autoTelemetryEnabled: false } : identityStore.getProfile()
  });
  void autoTelemetry.restore();
  syncCheckpoints();
  audioHelper = new AudioProcessHelper(PROJECT_ROOT);

  setupMediaHandlers();
  registerIpcHandlers();
  registerUpdater();
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

let quitting = false;
let flushed = false;
app.on('before-quit', (event) => {
  if (autoTelemetry && !flushed) {
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    syncTray(false);
    syncCheckpoints();
    void autoTelemetry.flush().finally(() => {
      flushed = true;
      app.quit();
    });
    return;
  }
  if (embeddedHostServer) {
    const srv = embeddedHostServer;
    embeddedHostServer = null;
    try { srv.stop(); } catch { /* ignore */ }
  }
});

app.on('window-all-closed', () => {
  if (audioHelper) audioHelper.stopLoopback();
  if (process.platform !== 'darwin') app.quit();
});
