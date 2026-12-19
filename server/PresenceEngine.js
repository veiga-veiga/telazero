'use strict';

const crypto = require('crypto');
const { MSG, STREAM_MODE, sanitizeDisplayName, normalizeFriendCode, sanitizeSlot } = require('./protocol');

/**
 * PresenceEngine v2 — Núcleo de presença, lista de amigos sem login,
 * ACL estrita de Modo Privado e suporte a slots paralelos (`a` / `b`)
 * para renovação de conexão WebRTC Make-Before-Break (Hot-Swap sem corte).
 */
class PresenceEngine {
  constructor() {
    /** @type {Map<string, object>} userId -> UserRecord */
    this.users = new Map();
    /** @type {Map<string, string>} normalizedFriendCode -> userId */
    this.codeToUserId = new Map();
    /** @type {Map<object, object>} socket -> { userId, role: 'main'|'popout', popoutId?: string } */
    this.socketMeta = new Map();
  }

  _send(socket, payload) {
    if (socket && typeof socket.sendJson === 'function') {
      socket.sendJson(payload);
    }
  }

  _getUser(userId) {
    return this.users.get(userId) || null;
  }

  registerMain(socket, payload) {
    const userId = typeof payload.userId === 'string' && payload.userId.trim()
      ? payload.userId.trim().slice(0, 64)
      : crypto.randomUUID();

    const displayName = sanitizeDisplayName(payload.displayName);
    const requestedCode = normalizeFriendCode(payload.friendCode);
    const friendCode = requestedCode || this._generateUniqueCode();
    const avatarColor = typeof payload.avatarColor === 'string' ? payload.avatarColor.slice(0, 20) : '#6366f1';

    let user = this.users.get(userId);
    if (!user) {
      let finalCode = friendCode;
      if (this.codeToUserId.has(finalCode) && this.codeToUserId.get(finalCode) !== userId) {
        finalCode = this._generateUniqueCode();
      }
      user = {
        userId,
        displayName,
        friendCode: finalCode,
        avatarColor,
        sessionToken: crypto.randomBytes(24).toString('hex'),
        mainSocket: socket,
        popoutSockets: new Map(),
        online: true,
        friends: new Set(),
        knownFriendProfiles: new Map(),
        activeStream: null
      };
      this.users.set(userId, user);
      this.codeToUserId.set(finalCode, userId);
    } else {
      if (user.mainSocket && user.mainSocket !== socket) {
        this.socketMeta.delete(user.mainSocket);
      }
      user.displayName = displayName;
      user.avatarColor = avatarColor;
      user.mainSocket = socket;
      user.online = true;
    }

    this.socketMeta.set(socket, { userId, role: 'main' });

    if (Array.isArray(payload.friends)) {
      for (const f of payload.friends) {
        if (!f || typeof f.userId !== 'string' || f.userId === userId) continue;
        user.friends.add(f.userId);
        user.knownFriendProfiles.set(f.userId, {
          userId: f.userId,
          displayName: sanitizeDisplayName(f.displayName),
          friendCode: normalizeFriendCode(f.friendCode || ''),
          avatarColor: f.avatarColor || '#10b981'
        });
        const existingFriend = this.users.get(f.userId);
        if (existingFriend) {
          existingFriend.friends.add(userId);
          existingFriend.knownFriendProfiles.set(userId, this._publicIdentity(user));
        }
      }
    }

    this._send(socket, {
      type: MSG.REGISTERED,
      userId: user.userId,
      displayName: user.displayName,
      friendCode: user.friendCode,
      sessionToken: user.sessionToken
    });

    this._sendFriendsSnapshot(user);
    this._broadcastPresenceToFriends(user);
  }

  registerPopout(socket, payload) {
    const user = this._getUser(payload.userId);
    if (!user || !user.online || user.sessionToken !== payload.sessionToken) {
      this._send(socket, { type: MSG.ERROR, code: 'UNAUTHORIZED_POPOUT', message: 'Sessão pop-out inválida.' });
      return;
    }

    const popoutId = typeof payload.popoutId === 'string' && payload.popoutId
      ? payload.popoutId.slice(0, 64)
      : crypto.randomUUID();

    user.popoutSockets.set(popoutId, socket);
    this.socketMeta.set(socket, { userId: user.userId, role: 'popout', popoutId });

    this._send(socket, {
      type: MSG.POPOUT_REGISTERED,
      userId: user.userId,
      popoutId
    });
  }

  updateProfile(socket, payload) {
    const meta = this.socketMeta.get(socket);
    if (!meta || meta.role !== 'main') return;
    const user = this._getUser(meta.userId);
    if (!user) return;

    if (payload.displayName) user.displayName = sanitizeDisplayName(payload.displayName);
    if (payload.avatarColor) user.avatarColor = String(payload.avatarColor).slice(0, 20);
    this._broadcastPresenceToFriends(user);
  }

  addFriendByCode(socket, payload) {
    const meta = this.socketMeta.get(socket);
    if (!meta || meta.role !== 'main') return;
    const requester = this._getUser(meta.userId);
    if (!requester) return;

    const code = normalizeFriendCode(payload.friendCode);
    if (!code) {
      this._send(socket, { type: MSG.ERROR, code: 'INVALID_CODE', message: 'Informe um código de amigo válido.' });
      return;
    }

    const targetId = this.codeToUserId.get(code);
    if (!targetId) {
      this._send(socket, {
        type: MSG.ERROR,
        code: 'FRIEND_NOT_FOUND',
        message: `Nenhum amigo encontrado com o código #${code}. Peça para ele abrir o TelaZero.`
      });
      return;
    }

    if (targetId === requester.userId) {
      this._send(socket, { type: MSG.ERROR, code: 'SELF_ADD', message: 'Você não pode adicionar seu próprio código.' });
      return;
    }

    const target = this._getUser(targetId);
    if (!target) return;

    requester.friends.add(target.userId);
    requester.knownFriendProfiles.set(target.userId, this._publicIdentity(target));
    target.friends.add(requester.userId);
    target.knownFriendProfiles.set(requester.userId, this._publicIdentity(requester));

    this._send(requester.mainSocket, {
      type: MSG.FRIEND_ADDED,
      friend: this._buildFriendViewFor(target, requester.userId)
    });

    if (target.online && target.mainSocket) {
      this._send(target.mainSocket, {
        type: MSG.FRIEND_ADDED,
        friend: this._buildFriendViewFor(requester, target.userId)
      });
    }
  }

  removeFriend(socket, payload) {
    const meta = this.socketMeta.get(socket);
    if (!meta || meta.role !== 'main') return;
    const requester = this._getUser(meta.userId);
    if (!requester) return;

    const targetId = payload.friendUserId;
    if (!targetId) return;

    requester.friends.delete(targetId);
    requester.knownFriendProfiles.delete(targetId);

    const target = this._getUser(targetId);
    if (target) {
      target.friends.delete(requester.userId);
      target.knownFriendProfiles.delete(requester.userId);
      this._evictViewerFromStream(requester, targetId);
      this._evictViewerFromStream(target, requester.userId);

      if (target.online && target.mainSocket) {
        this._send(target.mainSocket, { type: MSG.FRIEND_REMOVED, friendUserId: requester.userId });
      }
    }

    this._send(requester.mainSocket, { type: MSG.FRIEND_REMOVED, friendUserId: targetId });
  }

  startStream(socket, payload) {
    const meta = this.socketMeta.get(socket);
    if (!meta || meta.role !== 'main') return;
    const broadcaster = this._getUser(meta.userId);
    if (!broadcaster) return;

    const mode = payload.mode === STREAM_MODE.PRIVATE ? STREAM_MODE.PRIVATE : STREAM_MODE.PUBLIC;
    const allowedIds = new Set();

    if (mode === STREAM_MODE.PRIVATE && Array.isArray(payload.allowedIds)) {
      for (const id of payload.allowedIds) {
        if (typeof id === 'string' && broadcaster.friends.has(id)) {
          allowedIds.add(id);
        }
      }
    }

    const streamId = `str_${crypto.randomBytes(10).toString('hex')}`;
    broadcaster.activeStream = {
      streamId,
      mode,
      allowedIds,
      sourceLabel: typeof payload.sourceLabel === 'string' ? payload.sourceLabel.slice(0, 60) : 'Tela',
      quality: typeof payload.quality === 'string' ? payload.quality.slice(0, 20) : '1080p60',
      audioMode: typeof payload.audioMode === 'string' ? payload.audioMode.slice(0, 40) : 'none',
      hasSystemAudio: Boolean(payload.hasSystemAudio),
      hasMic: Boolean(payload.hasMic),
      micLocked: Boolean(payload.micLocked),
      startedAt: Date.now(),
      viewers: new Map() // viewerKey -> { viewerKey, viewerUserId, displayName, slot, popoutId, socket }
    };

    this._send(broadcaster.mainSocket, {
      type: MSG.STREAM_STARTED_ACK,
      stream: this._buildOwnerStreamSummary(broadcaster.activeStream)
    });

    this._broadcastPresenceToFriends(broadcaster);
  }

  updateStreamAccess(socket, payload) {
    const meta = this.socketMeta.get(socket);
    if (!meta || meta.role !== 'main') return;
    const broadcaster = this._getUser(meta.userId);
    if (!broadcaster || !broadcaster.activeStream) return;

    const stream = broadcaster.activeStream;
    const prevAllowedSnapshot = new Set();
    for (const fid of broadcaster.friends) {
      if (this._canUserSeeStream(broadcaster, fid)) {
        prevAllowedSnapshot.add(fid);
      }
    }

    if (payload.mode === STREAM_MODE.PRIVATE || payload.mode === STREAM_MODE.PUBLIC) {
      stream.mode = payload.mode;
    }

    if (Array.isArray(payload.allowedIds)) {
      stream.allowedIds = new Set(
        payload.allowedIds.filter((id) => typeof id === 'string' && broadcaster.friends.has(id))
      );
    }

    if (typeof payload.hasMic === 'boolean') stream.hasMic = payload.hasMic;
    if (typeof payload.micLocked === 'boolean') stream.micLocked = payload.micLocked;
    if (typeof payload.hasSystemAudio === 'boolean') stream.hasSystemAudio = payload.hasSystemAudio;
    if (typeof payload.sourceLabel === 'string') stream.sourceLabel = payload.sourceLabel.slice(0, 60);

    for (const friendId of prevAllowedSnapshot) {
      if (!this._canUserSeeStream(broadcaster, friendId)) {
        this._evictViewerFromStream(broadcaster, friendId);
      }
    }

    this._send(broadcaster.mainSocket, {
      type: MSG.STREAM_ACCESS_UPDATED_ACK,
      stream: this._buildOwnerStreamSummary(stream)
    });

    this._broadcastPresenceToFriends(broadcaster);
    this._notifyOwnerViewers(broadcaster);
  }

  stopStream(socket) {
    const meta = this.socketMeta.get(socket);
    if (!meta || meta.role !== 'main') return;
    const broadcaster = this._getUser(meta.userId);
    if (!broadcaster || !broadcaster.activeStream) return;

    const previousStream = broadcaster.activeStream;
    broadcaster.activeStream = null;

    const notifiedSockets = new Set();
    for (const viewerEntry of previousStream.viewers.values()) {
      if (notifiedSockets.has(viewerEntry.socket)) continue;
      notifiedSockets.add(viewerEntry.socket);
      this._send(viewerEntry.socket, {
        type: MSG.WATCH_DENIED,
        broadcasterId: broadcaster.userId,
        reason: 'STREAM_ENDED'
      });
    }

    this._send(broadcaster.mainSocket, { type: MSG.STREAM_STOPPED_ACK });
    this._broadcastPresenceToFriends(broadcaster);
  }

  /**
   * Solicitação de visualização (suporta `slot: 'a' | 'b'` para Hot-Swap Make-Before-Break).
   */
  handleWatchRequest(socket, payload) {
    const meta = this.socketMeta.get(socket);
    if (!meta) return;
    const viewer = this._getUser(meta.userId);
    const broadcaster = this._getUser(payload.broadcasterId);
    const slot = sanitizeSlot(payload.slot);

    if (!viewer || !broadcaster || !broadcaster.online || !broadcaster.activeStream) {
      this._send(socket, {
        type: MSG.WATCH_DENIED,
        broadcasterId: payload.broadcasterId,
        slot,
        reason: 'NOT_LIVE'
      });
      return;
    }

    const stream = broadcaster.activeStream;
    if (!this._canUserSeeStream(broadcaster, viewer.userId) ||
        (payload.streamId && payload.streamId !== stream.streamId)) {
      this._send(socket, {
        type: MSG.WATCH_DENIED,
        broadcasterId: broadcaster.userId,
        slot,
        reason: 'UNAUTHORIZED'
      });
      return;
    }

    const viewerKey = this._makeViewerKey(meta, slot);
    stream.viewers.set(viewerKey, {
      viewerKey,
      viewerUserId: viewer.userId,
      displayName: viewer.displayName,
      slot,
      popoutId: meta.popoutId || null,
      socket
    });

    this._send(broadcaster.mainSocket, {
      type: MSG.WATCH_REQUEST,
      streamId: stream.streamId,
      viewerKey,
      slot,
      viewerUserId: viewer.userId,
      viewerName: viewer.displayName
    });

    this._notifyOwnerViewers(broadcaster);
  }

  /**
   * Encerra visualização de um slot específico (usado após Hot-Swap) ou de todos os slots deste socket.
   */
  handleWatchStop(socket, payload) {
    const meta = this.socketMeta.get(socket);
    if (!meta) return;
    const broadcaster = this._getUser(payload.broadcasterId);
    if (!broadcaster || !broadcaster.activeStream) return;

    let changed = false;
    if (payload.slot) {
      const slot = sanitizeSlot(payload.slot);
      const viewerKey = this._makeViewerKey(meta, slot);
      if (broadcaster.activeStream.viewers.delete(viewerKey)) {
        changed = true;
        this._send(broadcaster.mainSocket, {
          type: MSG.WATCH_STOP,
          viewerKey,
          slot,
          viewerUserId: meta.userId
        });
      }
    } else {
      // Remove todos os slots pertencentes a este socket
      for (const [viewerKey, entry] of Array.from(broadcaster.activeStream.viewers.entries())) {
        if (entry.socket === socket) {
          broadcaster.activeStream.viewers.delete(viewerKey);
          changed = true;
          this._send(broadcaster.mainSocket, {
            type: MSG.WATCH_STOP,
            viewerKey,
            slot: entry.slot,
            viewerUserId: meta.userId
          });
        }
      }
    }

    if (changed) {
      this._notifyOwnerViewers(broadcaster);
    }
  }

  /**
   * Repassa telemetria de captura/envio do transmissor (FPS capturado, FPS enviado, encoder GPU)
   * apenas para os espectadores atualmente conectados e autorizados na ACL da transmissão.
   */
  relayStreamTelemetry(socket, payload) {
    const meta = this.socketMeta.get(socket);
    if (!meta || meta.role !== 'main') return;

    const broadcaster = this._getUser(meta.userId);
    if (!broadcaster || !broadcaster.activeStream) return;
    const stream = broadcaster.activeStream;
    if (payload.streamId && payload.streamId !== stream.streamId) return;

    const outMsg = {
      type: MSG.STREAM_TELEMETRY,
      fromUserId: broadcaster.userId,
      streamId: stream.streamId,
      capturedFps: Number(payload.capturedFps ?? 0),
      rawCaptureFps: Number(payload.rawCaptureFps ?? 0),
      pacedFps: Number(payload.pacedFps ?? 0),
      sentFps: Number(payload.sentFps ?? 0),
      targetFps: Number(payload.targetFps ?? 60),
      sentBitrateKbps: Number(payload.sentBitrateKbps ?? 0),
      codec: String(payload.codec || ''),
      encoderImplementation: String(payload.encoderImplementation || ''),
      powerEfficientEncoder: typeof payload.powerEfficientEncoder === 'boolean' ? payload.powerEfficientEncoder : null,
      qualityLimitationReason: String(payload.qualityLimitationReason || 'none'),
      cfrMode: String(payload.cfrMode || 'native')
    };

    const sentSockets = new Set();
    for (const viewerEntry of stream.viewers.values()) {
      if (sentSockets.has(viewerEntry.socket)) continue;
      if (!this._canUserSeeStream(broadcaster, viewerEntry.viewerUserId)) continue;
      sentSockets.add(viewerEntry.socket);
      this._send(viewerEntry.socket, outMsg);
    }
  }

  relayRtcSignal(socket, payload) {
    const meta = this.socketMeta.get(socket);
    if (!meta) return;

    const { type, targetUserId, targetViewerKey, streamId } = payload;

    // Caso 1: Transmissor -> Espectador (Offer ou ICE)
    if (meta.role === 'main' && targetViewerKey) {
      const broadcaster = this._getUser(meta.userId);
      if (!broadcaster || !broadcaster.activeStream) return;
      const stream = broadcaster.activeStream;
      if (streamId && streamId !== stream.streamId) return;

      const viewerEntry = stream.viewers.get(targetViewerKey);
      if (!viewerEntry) return;
      if (!this._canUserSeeStream(broadcaster, viewerEntry.viewerUserId)) return;

      this._send(viewerEntry.socket, {
        type,
        fromUserId: broadcaster.userId,
        streamId: stream.streamId,
        viewerKey: targetViewerKey,
        slot: viewerEntry.slot,
        sdp: payload.sdp,
        candidate: payload.candidate
      });
      return;
    }

    // Caso 2: Espectador -> Transmissor (Answer ou ICE)
    if (targetUserId) {
      const broadcaster = this._getUser(targetUserId);
      if (!broadcaster || !broadcaster.online || !broadcaster.activeStream) return;
      const stream = broadcaster.activeStream;

      const slot = sanitizeSlot(payload.slot);
      const viewerKey = this._makeViewerKey(meta, slot);
      if (!this._canUserSeeStream(broadcaster, meta.userId)) return;
      if (streamId && streamId !== stream.streamId) return;
      if (!stream.viewers.has(viewerKey)) return;

      this._send(broadcaster.mainSocket, {
        type,
        fromUserId: meta.userId,
        viewerKey,
        slot,
        streamId: stream.streamId,
        sdp: payload.sdp,
        candidate: payload.candidate
      });
    }
  }

  handleDisconnect(socket) {
    const meta = this.socketMeta.get(socket);
    if (!meta) return;
    this.socketMeta.delete(socket);

    const user = this._getUser(meta.userId);
    if (!user) return;

    if (meta.role === 'popout') {
      user.popoutSockets.delete(meta.popoutId);
      this._removeSocketFromAllStreams(socket);
      return;
    }

    if (user.mainSocket !== socket) return;
    user.online = false;
    user.mainSocket = null;

    this._removeSocketFromAllStreams(socket);

    if (user.activeStream) {
      const oldStream = user.activeStream;
      user.activeStream = null;
      const notifiedSockets = new Set();
      for (const viewerEntry of oldStream.viewers.values()) {
        if (notifiedSockets.has(viewerEntry.socket)) continue;
        notifiedSockets.add(viewerEntry.socket);
        this._send(viewerEntry.socket, {
          type: MSG.WATCH_DENIED,
          broadcasterId: user.userId,
          reason: 'STREAM_ENDED'
        });
      }
    }

    this._broadcastPresenceToFriends(user);
  }

  // ===== Helpers internos =====

  _generateUniqueCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    for (let attempt = 0; attempt < 100; attempt++) {
      let code = '';
      for (let i = 0; i < 4; i++) code += chars[crypto.randomInt(0, chars.length)];
      if (!this.codeToUserId.has(code)) return code;
    }
    return crypto.randomBytes(3).toString('hex').toUpperCase();
  }

  _makeViewerKey(meta, slot = 'a') {
    const cleanSlot = sanitizeSlot(slot);
    return meta.role === 'popout'
      ? `${meta.userId}:popout:${meta.popoutId}:${cleanSlot}`
      : `${meta.userId}:main:${cleanSlot}`;
  }

  _publicIdentity(user) {
    return {
      userId: user.userId,
      displayName: user.displayName,
      friendCode: user.friendCode,
      avatarColor: user.avatarColor
    };
  }

  _canUserSeeStream(broadcaster, viewerUserId) {
    if (!broadcaster.online || !broadcaster.activeStream) return false;
    if (!broadcaster.friends.has(viewerUserId)) return false;

    const stream = broadcaster.activeStream;
    if (stream.mode === STREAM_MODE.PUBLIC) return true;
    return stream.allowedIds.has(viewerUserId);
  }

  _buildFriendViewFor(friendUser, observerUserId) {
    const canSeeLive = this._canUserSeeStream(friendUser, observerUserId);
    const stream = canSeeLive ? friendUser.activeStream : null;

    return {
      userId: friendUser.userId,
      displayName: friendUser.displayName,
      friendCode: friendUser.friendCode,
      avatarColor: friendUser.avatarColor,
      status: !friendUser.online ? 'offline' : (stream ? 'live' : 'online'),
      stream: stream ? {
        streamId: stream.streamId,
        mode: stream.mode,
        sourceLabel: stream.sourceLabel,
        quality: stream.quality || '1080p60',
        hasSystemAudio: stream.hasSystemAudio,
        hasMic: stream.hasMic,
        micLocked: stream.micLocked,
        startedAt: stream.startedAt,
        viewerCount: this._uniqueViewerCount(stream)
      } : null
    };
  }

  _buildOwnerStreamSummary(stream) {
    const viewers = [];
    const seen = new Set();
    for (const v of stream.viewers.values()) {
      if (!seen.has(v.viewerUserId)) {
        seen.add(v.viewerUserId);
        viewers.push({ userId: v.viewerUserId, displayName: v.displayName });
      }
    }
    return {
      streamId: stream.streamId,
      mode: stream.mode,
      allowedIds: Array.from(stream.allowedIds),
      sourceLabel: stream.sourceLabel,
      quality: stream.quality || '1080p60',
      audioMode: stream.audioMode,
      hasSystemAudio: stream.hasSystemAudio,
      hasMic: stream.hasMic,
      micLocked: stream.micLocked,
      startedAt: stream.startedAt,
      viewers
    };
  }

  _uniqueViewerCount(stream) {
    const set = new Set();
    for (const v of stream.viewers.values()) set.add(v.viewerUserId);
    return set.size;
  }

  _sendFriendsSnapshot(user) {
    const friendsList = [];
    for (const friendId of user.friends) {
      const friendObj = this.users.get(friendId);
      if (friendObj) {
        friendsList.push(this._buildFriendViewFor(friendObj, user.userId));
      } else {
        const cached = user.knownFriendProfiles.get(friendId);
        if (cached) {
          friendsList.push({ ...cached, status: 'offline', stream: null });
        }
      }
    }
    this._send(user.mainSocket, { type: MSG.FRIENDS_STATE, friends: friendsList });
  }

  _broadcastPresenceToFriends(user) {
    for (const friendId of user.friends) {
      const friendObj = this.users.get(friendId);
      if (friendObj && friendObj.online && friendObj.mainSocket) {
        this._send(friendObj.mainSocket, {
          type: MSG.FRIEND_STATUS_CHANGED,
          friend: this._buildFriendViewFor(user, friendObj.userId)
        });
      }
    }
  }

  _evictViewerFromStream(broadcaster, viewerUserId) {
    if (!broadcaster.activeStream) return;
    const toRemove = [];
    for (const [viewerKey, entry] of broadcaster.activeStream.viewers.entries()) {
      if (entry.viewerUserId === viewerUserId) {
        toRemove.push({ viewerKey, entry });
      }
    }
    const notifiedSockets = new Set();
    for (const { viewerKey, entry } of toRemove) {
      broadcaster.activeStream.viewers.delete(viewerKey);
      if (!notifiedSockets.has(entry.socket)) {
        notifiedSockets.add(entry.socket);
        this._send(entry.socket, {
          type: MSG.WATCH_DENIED,
          broadcasterId: broadcaster.userId,
          reason: 'ACCESS_REVOKED'
        });
      }
      this._send(broadcaster.mainSocket, {
        type: MSG.WATCH_STOP,
        viewerKey,
        slot: entry.slot,
        viewerUserId
      });
    }
  }

  _removeSocketFromAllStreams(socket) {
    for (const other of this.users.values()) {
      if (!other.activeStream) continue;
      let changed = false;
      for (const [viewerKey, entry] of Array.from(other.activeStream.viewers.entries())) {
        if (entry.socket === socket) {
          other.activeStream.viewers.delete(viewerKey);
          changed = true;
          this._send(other.mainSocket, { type: MSG.WATCH_STOP, viewerKey, slot: entry.slot });
        }
      }
      if (changed) this._notifyOwnerViewers(other);
    }
  }

  _notifyOwnerViewers(broadcaster) {
    if (!broadcaster.online || !broadcaster.mainSocket || !broadcaster.activeStream) return;
    this._send(broadcaster.mainSocket, {
      type: MSG.VIEWERS_UPDATED,
      stream: this._buildOwnerStreamSummary(broadcaster.activeStream)
    });
  }
}

module.exports = { PresenceEngine };
