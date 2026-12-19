'use strict';

/**
 * Protocolo compartilhado entre Servidor de Presença/Sinalização e Clientes telazero v4.
 * Inclui slots paralelos (`slot: 'a' | 'b'`) para Hot-Swap Make-Before-Break e
 * telemetria em tempo real do transmissor (`stream_telemetry`) para diagnóstico fim-a-fim.
 */

const MSG = Object.freeze({
  // Identidade e Sessão
  REGISTER: 'register',
  REGISTERED: 'registered',
  REGISTER_POPOUT: 'register_popout',
  POPOUT_REGISTERED: 'popout_registered',
  UPDATE_PROFILE: 'update_profile',
  PING: 'ping',
  PONG: 'pong',

  // Amizades (por código curto #XXXX)
  SYNC_FRIENDS: 'sync_friends',
  ADD_FRIEND_BY_CODE: 'add_friend_by_code',
  REMOVE_FRIEND: 'remove_friend',
  FRIEND_ADDED: 'friend_added',
  FRIEND_REMOVED: 'friend_removed',
  FRIENDS_STATE: 'friends_state',
  FRIEND_STATUS_CHANGED: 'friend_status_changed',

  // Transmissão & Modo Privado Invisível
  START_STREAM: 'start_stream',
  UPDATE_STREAM_ACCESS: 'update_stream_access',
  STOP_STREAM: 'stop_stream',
  STREAM_STARTED_ACK: 'stream_started_ack',
  STREAM_ACCESS_UPDATED_ACK: 'stream_access_updated_ack',
  STREAM_STOPPED_ACK: 'stream_stopped_ack',
  VIEWERS_UPDATED: 'viewers_updated',

  // Telemetria em tempo real (Transmissor -> Espectadores autorizados)
  STREAM_TELEMETRY: 'stream_telemetry',

  // Sinalização WebRTC P2P (com validação ACL obrigatória + slot para Hot-Swap sem corte)
  WATCH_REQUEST: 'watch_request',
  WATCH_STOP: 'watch_stop',
  WATCH_DENIED: 'watch_denied',
  RTC_OFFER: 'rtc_offer',
  RTC_ANSWER: 'rtc_answer',
  RTC_ICE: 'rtc_ice',

  // Erros
  ERROR: 'error'
});

const STREAM_MODE = Object.freeze({
  PUBLIC: 'public',
  PRIVATE: 'private'
});

function sanitizeDisplayName(name) {
  if (typeof name !== 'string') return 'Usuario';
  const cleaned = name.trim().replace(/[^\p{L}\p{N}_\-. ]/gu, '').slice(0, 24);
  return cleaned || 'Usuario';
}

function normalizeFriendCode(code) {
  if (typeof code !== 'string') return '';
  return code.trim().toUpperCase().replace(/^#/, '').replace(/[^A-Z0-9-]/g, '').slice(0, 12);
}

function sanitizeSlot(slot) {
  if (typeof slot !== 'string') return 'a';
  const clean = slot.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 12);
  return clean || 'a';
}

function safeJsonParse(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

module.exports = {
  MSG,
  STREAM_MODE,
  sanitizeDisplayName,
  normalizeFriendCode,
  sanitizeSlot,
  safeJsonParse
};
