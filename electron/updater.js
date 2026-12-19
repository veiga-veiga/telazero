'use strict';

const semver = require('semver');
const endpoint = 'https://api.github.com/repos/veiga-veiga/telazero/releases/latest';

function newer(tag, current) {
  return Boolean(semver.valid(tag) && semver.valid(current) && semver.gt(tag, current));
}

function safeRelease(url) {
  return typeof url === 'string' && /^https:\/\/github\.com\/veiga-veiga\/telazero\/releases\/(latest|tag\/[a-zA-Z0-9][a-zA-Z0-9.+_-]*)$/.test(url);
}

function createUpdater({ app, shell, notify, portable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR),
  client, request = fetch, log = console.warn }) {
  const enabled = app.isPackaged;
  let status = { phase: 'idle', portable };
  let release;
  function send(phase, data = {}) {
    status = { phase, portable, ...data };
    notify(status);
    return status;
  }

  if (enabled && !portable) {
    client ??= require('electron-updater').autoUpdater;
    client.autoDownload = false;
    client.autoInstallOnAppQuit = true;
    client.logger = null;
    client.on('error', err => {
      log('Updater', err.code || 'error');
      if (status.phase === 'installing') {
        send('ready', { version: status.version, notes: status.notes, failed: true });
      }
    });
    client.on('download-progress', ({ percent }) => {
      if (status.phase === 'downloading') {
        send('downloading', { ...status, percent: Math.max(0, Math.min(100, Math.round(percent))) });
      }
    });
    client.on('update-downloaded', () => {
      if (status.phase === 'downloading') send('ready', { version: status.version, notes: status.notes });
    });
  }

  async function lookup() {
    if (!portable) {
      const result = await client.checkForUpdates();
      if (!result) throw new Error('Unavailable');
      return result.isUpdateAvailable ? result.updateInfo : null;
    }
    const response = await request(endpoint, { signal: AbortSignal.timeout(15000), redirect: 'error' });
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    if (!safeRelease(data.html_url)) throw new Error('Invalid release');
    release = data.html_url;
    return { version: data.tag_name, releaseNotes: data.body };
  }

  async function check(manual = false) {
    if (!enabled) return manual ? send('dev') : status;
    if (['checking', 'downloading', 'ready', 'installing'].includes(status.phase)) return status;
    const previous = status;
    send('checking');
    let timer;
    try {
      const info = await Promise.race([lookup(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Timeout')), 16000);
      })]);
      if (info && !semver.valid(info.version)) throw new Error('Invalid version');
      if (!info || !newer(info.version, app.getVersion())) return send('current');
      return send('available', { version: semver.valid(info.version),
        notes: typeof info.releaseNotes === 'string' ? info.releaseNotes.slice(0, 2000) : '' });
    } catch (err) {
      log('Updater', err.code || err.message);
      if (previous.phase === 'available') return send('available', { ...previous, failed: true });
      return send(manual ? 'error' : 'idle');
    } finally {
      clearTimeout(timer);
    }
  }

  async function download() {
    if (!enabled || portable || status.phase !== 'available') return;
    const { version, notes } = status;
    send('downloading', { version, notes, percent: 0 });
    try {
      await client.downloadUpdate();
    } catch {
      send('available', { version, notes, failed: true });
    }
  }

  function install() {
    if (!enabled || portable || status.phase !== 'ready') return;
    const { version, notes } = status;
    send('installing', { version, notes });
    try { client.quitAndInstall(); }
    catch { send('ready', { version, notes, failed: true }); }
  }

  async function openRelease() {
    if (!enabled || !portable || status.phase !== 'available' || !safeRelease(release)) return;
    try { await shell.openExternal(release); }
    catch { send('available', { ...status, failed: true }); }
  }

  let periodicTimer = null;

  function startPeriodicChecks(intervalMs = 30 * 60 * 1000) {
    stopPeriodicChecks();
    if (!enabled) return null;
    periodicTimer = setInterval(() => {
      if (['checking', 'downloading', 'ready', 'installing'].includes(status.phase)) return;
      void check(false);
    }, intervalMs);
    if (typeof periodicTimer.unref === 'function') periodicTimer.unref();
    return periodicTimer;
  }

  function stopPeriodicChecks() {
    if (periodicTimer) {
      clearInterval(periodicTimer);
      periodicTimer = null;
    }
  }

  return { check, download, install, openRelease, startPeriodicChecks, stopPeriodicChecks, snapshot: () => status };
}

module.exports = { createUpdater, newer, safeRelease };
