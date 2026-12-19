'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_CLOUD_SERVER_URL = 'wss://telazero-server.caslu-apps.workers.dev';

function normalizeCodec(value) {
  return value === 'vp9' ? 'vp9' : 'h264';
}

const AVATAR_COLORS = [
  '#6366f1', '#10b981', '#f59e0b', '#ec4899', '#06b6d4', '#8b5cf6', '#ef4444'
];

function generateFriendCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += chars[crypto.randomInt(0, chars.length)];
  }
  return out;
}

class IdentityStore {
  constructor(userDataDir, options = {}) {
    this.filePath = path.join(userDataDir, 'telazero-profile.json');
    this.autoName = options.autoName || '';
    this.explicitServerUrl = Boolean(options.explicitServerUrl);
    this.defaultServerUrl = options.serverUrl || DEFAULT_CLOUD_SERVER_URL;
    try {
      this.data = this._load();
    } catch (err) {
      this.data = this._unreadable(err);
    }
  }

  _load() {
    let raw;
    try {
      raw = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') return this._unreadable(err);
      const fresh = this._createDefault();
      this._save(fresh);
      return fresh;
    }

    try {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
          ('autoTelemetryEnabled' in parsed && typeof parsed.autoTelemetryEnabled !== 'boolean')) {
        throw new Error('Perfil ou preferência de diagnóstico inválida.');
      }
      const def = this._createDefault();
      const merged = {
        ...def,
        ...parsed,
        minimizeToTray: parsed.minimizeToTray === true,
        telemetryNoticeSeen: parsed.telemetryNoticeSeen === true,
        autoTelemetryEnabled: parsed.autoTelemetryEnabled !== false,
        audioPrefs: { ...def.audioPrefs, ...(parsed.audioPrefs || {}) },
        recoveryPrefs: { ...def.recoveryPrefs, ...(parsed.recoveryPrefs || {}) },
        friends: Array.isArray(parsed.friends) ? parsed.friends : []
      };
      let migrated = typeof parsed.minimizeToTray !== 'boolean' || typeof parsed.autoTelemetryEnabled !== 'boolean' || typeof parsed.telemetryNoticeSeen !== 'boolean';
      const codec = normalizeCodec(merged.audioPrefs.preferredCodec);
      if (codec !== merged.audioPrefs.preferredCodec) {
        merged.audioPrefs.preferredCodec = codec;
        migrated = true;
      }
      if (merged.recoveryPrefs.captureEngine === 'wgc' || merged.recoveryPrefs.captureEngine === 'dxgi') {
        merged.recoveryPrefs.captureEngine = 'wgc-v45';
        migrated = true;
      }
      if ((parsed.profileSchemaVersion || 0) < 33) {
        merged.profileSchemaVersion = 33;
        merged.audioPrefs.cfrEnabled = false;
        migrated = true;
      }
      if ((parsed.profileSchemaVersion || 0) < 35) {
        merged.profileSchemaVersion = 35;
        if (!this.explicitServerUrl && (!merged.serverUrl || merged.serverUrl === 'ws://127.0.0.1:8787')) {
          merged.serverUrl = DEFAULT_CLOUD_SERVER_URL;
        }
        migrated = true;
      }
      if (this.explicitServerUrl) {
        merged.serverUrl = this.defaultServerUrl;
      }
      if (migrated) {
        this._save(merged);
      }
      return merged;
    } catch (err) {
      return this._unreadable(err);
    }
  }

  _unreadable(err) {
    this.loadError = err;
    console.warn('[IdentityStore] Perfil preservado em disco. Envios suspensos.', err.message);
    return { ...this._createDefault(), autoTelemetryEnabled: false };
  }

  _createDefault() {
    return {
      profileSchemaVersion: 35,
      userId: crypto.randomUUID(),
      displayName: this.autoName || '',
      friendCode: generateFriendCode(),
      avatarColor: AVATAR_COLORS[crypto.randomInt(0, AVATAR_COLORS.length)],
      serverUrl: this.defaultServerUrl,
      minimizeToTray: false,
      autoTelemetryEnabled: true,
      telemetryNoticeSeen: false,
      layoutMode: 'sidebar',
      friends: [],
      audioPrefs: {
        audioMode: 'system-loopback',
        excludedAppName: 'Discord.exe',
        micLocked: true,
        micEnabled: false,
        systemAudioEnabled: true,
        quality: '1080p60',
        preferredCodec: 'h264',
        cfrEnabled: false,
        streamProfile: 'gaming'
      },
      recoveryPrefs: {
        autoRecoveryEnabled: true,
        preventiveRefreshMinutes: 0,
        captureEngine: 'wgc-v45'
      }
    };
  }

  _save(data) {
    if (this.loadError) throw this.loadError;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { flag: 'wx', flush: true });
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch { /* preservar o erro de gravação */ }
      throw err;
    }
    this.data = data;
  }

  getProfile() {
    return { ...this.data };
  }

  saveTelemetryChoice(enabled) {
    if (typeof enabled !== 'boolean') throw new TypeError('Escolha de diagnóstico inválida.');
    this._save({ ...this.data, autoTelemetryEnabled: enabled, telemetryNoticeSeen: true });
    return this.getProfile();
  }

  updateProfile(patch) {
    const draft = this.getProfile();
    const allowedKeys = ['displayName', 'friendCode', 'avatarColor', 'serverUrl', 'layoutMode', 'audioPrefs', 'recoveryPrefs', 'minimizeToTray', 'autoTelemetryEnabled'];
    for (const key of allowedKeys) {
      if ((key === 'autoTelemetryEnabled' || key === 'minimizeToTray') && typeof patch[key] !== 'boolean') continue;
      if (patch[key] !== undefined) {
        if ((key === 'audioPrefs' || key === 'recoveryPrefs') && typeof patch[key] === 'object') {
          draft[key] = { ...draft[key], ...patch[key] };
          if (key === 'audioPrefs') draft.audioPrefs.preferredCodec = normalizeCodec(draft.audioPrefs.preferredCodec);
        } else {
          draft[key] = patch[key];
        }
      }
    }
    this._save(draft);
    return this.getProfile();
  }

  upsertFriend(friend) {
    if (!friend || !friend.userId) return this.data.friends;
    const idx = this.data.friends.findIndex((f) => f.userId === friend.userId);
    const clean = {
      userId: friend.userId,
      displayName: friend.displayName,
      friendCode: friend.friendCode,
      avatarColor: friend.avatarColor || '#10b981'
    };
    const friends = this.data.friends.slice();
    if (idx >= 0) friends[idx] = { ...friends[idx], ...clean };
    else friends.push(clean);
    this._save({ ...this.data, friends });
    return this.data.friends;
  }

  removeFriend(friendUserId) {
    const friends = this.data.friends.filter((f) => f.userId !== friendUserId);
    this._save({ ...this.data, friends });
    return this.data.friends;
  }

  exportBackup() {
    return {
      format: 'telazero-profile-backup-v1',
      exportedAt: new Date().toISOString(),
      userId: this.data.userId,
      displayName: this.data.displayName,
      friendCode: this.data.friendCode,
      avatarColor: this.data.avatarColor,
      friends: Array.isArray(this.data.friends) ? this.data.friends : []
    };
  }

  importBackup(raw) {
    if (!raw || typeof raw !== 'object') {
      throw new Error('Arquivo de backup inválido.');
    }
    if (typeof raw.userId !== 'string' || !raw.userId.trim()) {
      throw new Error('Backup sem identificador de usuário (userId).');
    }
    const draft = this.getProfile();
    draft.userId = raw.userId.trim().slice(0, 64);
    if (typeof raw.displayName === 'string' && raw.displayName.trim()) {
      draft.displayName = raw.displayName.trim().slice(0, 24);
    }
    if (typeof raw.friendCode === 'string' && raw.friendCode.trim()) {
      draft.friendCode = raw.friendCode.trim().toUpperCase().replace(/^#/, '').slice(0, 12);
    }
    if (typeof raw.avatarColor === 'string' && raw.avatarColor.trim()) {
      draft.avatarColor = raw.avatarColor.trim().slice(0, 20);
    }
    if (Array.isArray(raw.friends)) {
      draft.friends = raw.friends
        .filter((f) => f && typeof f.userId === 'string' && f.userId !== draft.userId)
        .map((f) => ({
          userId: f.userId,
          displayName: String(f.displayName || 'Amigo').slice(0, 24),
          friendCode: String(f.friendCode || '').toUpperCase().replace(/^#/, '').slice(0, 12),
          avatarColor: String(f.avatarColor || '#10b981').slice(0, 20)
        }));
    }
    this._save(draft);
    return this.getProfile();
  }
}

module.exports = { IdentityStore, generateFriendCode, DEFAULT_CLOUD_SERVER_URL };
