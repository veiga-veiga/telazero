'use strict';

const { createHash, randomUUID, randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const appVersion = require('../package.json').version;

function deriveReportsUrl(serverUrl) {
  try {
    const url = new URL(serverUrl);
    if (url.username || url.password || !['ws:', 'wss:'].includes(url.protocol)) return null;
    return (url.protocol === 'wss:' ? 'https://' : 'http://') + url.host + '/reports';
  } catch { return null; }
}

const critical = new Set(['JS_ERROR', 'UNHANDLED_REJECTION', 'ICE_FAILED', 'HOTSWAP_ABORTED_NO_FRAME']);
const events = new Set([...critical, 'HOTSWAP_STARTED', 'HOTSWAP_FAILED', 'HOTSWAP_COMPLETED',
  'BROADCAST_STARTED', 'BROADCAST_START_FAILED', 'LIVE_PROFILE_CHANGED', 'SIGNALING_ERROR',
  'ICE_CANDIDATE_QUEUED', 'ICE_CANDIDATE_DRAIN_ERROR', 'RTC_ANSWER_ERROR', 'FULLSCREEN_DOM_FALLBACK',
  'VIDEO_FREEZE', 'FRAMES_DROPPED_SPIKE', 'FPS_DROP', 'RESOLUTION_DOWNSCALE', 'HIGH_RTT',
  'PACKET_LOSS_SPIKE', 'HIGH_JITTER_BUFFER', 'CPU_THROTTLE', 'BANDWIDTH_LIMIT', 'WASAPI_STATUS',
  'BROADCAST_ENDED', 'WATCH_ENDED', 'WATCH_STARTED']);
const metrics = ('fps capturedFps rawCaptureFps pacedFps sentFps decodedFps targetFps width height ' +
  'bitrateKbps rttMs jitterMs jitterBufferDelayMs framesDropped framesDroppedDelta freezeDelta ' +
  'freezeDurationDeltaMs packetLossPct packetsLost packetsLostDelta remotePacketsLost peerCount ' +
  'line col durationMs timeoutMs freezeCount').split(' ');
const states = ['new','checking','connecting','connected','completed','failed','disconnected','closed'];

const wasapiStates = ['running','stopped','exited','missing_helper','invalid_pid','unverified_root',
  'stale_pid','startup_timeout','spawn_error','pipe_error','helper_error','cancelled'];
const failures = ['ICE_FAILED','ICE_DISCONNECTED','HOTSWAP_ABORTED_NO_FRAME','HOTSWAP_TIMEOUT',
  'NOT_LIVE','timeout','pc_failed','pc_closed','ENOENT','EACCES','EPERM','EPIPE', ...wasapiStates];
const enums = {
  reason: [...failures, 'MANUAL','MANUAL_PLAYER','AUTO_RECOVERY','AUTO_VIDEO_FREEZE',
    'AUTO_FRAMES_DROPPED','AUTO_PACKET_LOSS','AUTO_JITTER_BUFFER','AUTO_FPS_DROP',
    'PREVENTIVE_15M','PREVENTIVE_30M','PREVENTIVE_60M'],
  errorName: ['Error','TypeError','ReferenceError','RangeError','SyntaxError','DOMException',
    'NotAllowedError','NotFoundError','NotReadableError','OperationError','InvalidStateError',
    'AbortError','NetworkError','OverconstrainedError','TimeoutError','SecurityError'],
  errorCode: failures,
  codec: ['VP8','VP9','H264','H265','HEVC','h264','h265','vp8','vp9'],
  qualityLimitationReason: ['none','cpu','bandwidth','other'],
  captureMode: ['wgc-v45','compat','dxgi-legacy','native','wasapi-exclude','wasapi-include','system-loopback','virtual-device'],
  wasapiState: wasapiStates,
  wasapiMode: ['include','exclude']
};

function cleanRow(row) {
  const out = {};
  if (typeof row?.ts === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.ts)) out.ts = row.ts;
  for (const key of metrics) {
    const value = row?.[key] ?? row?.details?.[key];
    if (Number.isFinite(value)) out[key] = value;
  }
  for (const [key, options] of Object.entries(enums)) {
    const value = row?.[key] ?? row?.details?.[key];
    if (options.includes(value)) out[key] = value;
    if (key === 'errorCode' && (Number.isSafeInteger(value) ||
        (typeof value === 'string' && /^0x[0-9a-f]{8}$/i.test(value)))) out[key] = value;
  }
  if (events.has(row?.event)) out.event = row.event;
  if (['viewer','broadcaster'].includes(row?.role)) out.role = row.role;
  if (['host','srflx','prflx','relay'].includes(row?.candidateType)) out.candidateType = row.candidateType;
  for (const key of ['connectionState','iceConnectionState']) {
    if (states.includes(row?.[key])) out[key] = row[key];
  }
  if (typeof row?.wasapiOk === 'boolean') out.wasapiOk = row.wasapiOk;
  if (out.event === 'WASAPI_STATUS') {
    for (const key of ['excludedTargetFound', 'audioDeviceChanged']) {
      if (typeof row[key] === 'boolean') out[key] = row[key];
    }
  }
  return out;
}

const makeTag = () => randomBytes(3).toString('hex');
const defaultTag = makeTag();

function technicalSummary(report) {
  const samples = Array.isArray(report?.recentSamples) ? report.recentSamples : [];
  const roles = new Set(samples.map(s => s?.role));
  const inferred = roles.has('viewer') ? (roles.has('broadcaster') ? 'both' : 'viewer')
    : roles.has('broadcaster') ? 'broadcaster' : 'idle';
  const stage = report?.stage;
  const role = ['idle','both','viewer','broadcaster'].includes(stage?.role) ? stage.role : inferred;
  const primary = role === 'both' ? (stage?.primary === 'broadcaster' ? 'broadcaster' : 'viewer') : role;
  const size = n => Number.isInteger(n) && n > 0 && n <= 32768;
  const frame = primary !== 'idle' && samples.findLast(s => s?.role === primary && size(s.width) && size(s.height));
  const tag = report?.sessionTag;
  return { role, resolution: frame ? frame.width + 'x' + frame.height : null,
    sessionTag: typeof tag === 'string' && /^[0-9a-f]{6}$/.test(tag) ? tag : defaultTag };
}

function sanitizeReport(report, maxBytes = 180000) {
  const version = report?.appVersion;
  const result = {
    appVersion: typeof version === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) ? version : appVersion,
    summary: technicalSummary(report), recentEvents: [], recentSamples: []
  };
  if (typeof report?.wasapiOk === 'boolean') result.wasapiOk = report.wasapiOk;
  let left = Math.min(maxBytes, 180000) - Buffer.byteLength(JSON.stringify(result));
  for (const key of ['recentEvents','recentSamples']) {
    const rows = report?.[key];
    if (!Array.isArray(rows)) continue;
    const limit = key === 'recentEvents' ? 150 : 600;
    for (let i = rows.length - 1; i >= 0 && result[key].length < limit; i--) {
      const row = cleanRow(rows[i]);
      if (!Object.keys(row).some(k => k !== 'ts')) continue;
      const bytes = Buffer.byteLength(JSON.stringify(row)) + 1;
      if (bytes > left) break;
      result[key].push(row);
      left -= bytes;
    }
    result[key].reverse();
  }
  return JSON.stringify(result);
}

function atomicJson(file, value) {
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, JSON.stringify(value), { flag: 'wx', flush: true });
    fs.renameSync(temp, file);
    return true;
  } catch (err) {
    try { fs.rmSync(temp, { force: true }); } catch {}
    console.warn('Falha ao salvar diagnóstico', err.code);
    return false;
  }
}

// A allowlist fixa a ordem dos campos. O horário de cada ocorrência faz
// parte do histórico, enquanto sentAt e generatedAt ficam fora do corpo.
function snapshot(report) {
  const body = sanitizeReport(report);
  const data = JSON.parse(body);
  const { recentEvents, recentSamples, wasapiOk } = data;
  if (!recentEvents.length && !recentSamples.length && wasapiOk === undefined) return null;
  const hash = createHash('sha256').update(JSON.stringify({ recentEvents, recentSamples, wasapiOk })).digest('hex');
  return { body, data, hash };
}

class AutoTelemetry {
  constructor({ userData, getProfile, fetchImpl = global.fetch }) {
    this.sessionTag = makeTag();
    this.pendingFile = path.join(userData, 'pending-report.json');
    this.getProfile = getProfile;
    this.fetch = fetchImpl;
    this.hashFile = path.join(userData, 'telemetry-last.json');
    this.lastSentHash = null;
    this.pendingHash = null;
    this.queue = [];
    this.active = null;
    this.generation = 0;
    this.origin = this.endpoint();
    try {
      const receipt = JSON.parse(fs.readFileSync(this.hashFile, 'utf8'));
      if (receipt.endpoint === this.origin) this.lastSentHash = receipt.lastSentHash;
    } catch { /* Primeiro uso ou recibo ilegível. */ }
    this.latest = Promise.resolve(false);
    this.report = { sessionTag: this.sessionTag, recentSamples: [], recentEvents: [] };
    this.closing = false;
  }

  enabled() {
    const profile = this.getProfile();
    return profile?.autoTelemetryEnabled === true && profile.telemetryNoticeSeen === true;
  }

  awaitingChoice() {
    const profile = this.getProfile();
    return profile?.autoTelemetryEnabled === true && profile.telemetryNoticeSeen !== true;
  }

  clearPending() {
    this.pendingHash = null;
    try { fs.rmSync(this.pendingFile, { force: true }); }
    catch (err) { console.warn('Falha ao apagar relatório pendente', err.code); }
  }

  endpoint() { return deriveReportsUrl(this.getProfile()?.serverUrl); }

  cancelUploads() {
    this.generation++;
    this.active?.controller.abort();
    for (const job of this.queue.splice(0)) job.resolve(false);
  }

  optOut() {
    this.cancelUploads();
    this.report = { sessionTag: this.sessionTag, recentSamples: [], recentEvents: [] };
    this.clearPending();
  }

  syncOrigin() {
    const endpoint = this.endpoint();
    if (endpoint !== this.origin) {
      // Nunca transportar o histórico de uma origem para outra.
      this.optOut();
      this.lastSentHash = null;
      this.origin = endpoint;
    }
    return endpoint;
  }

  restore() {
    if (this.awaitingChoice()) return;
    if (!this.enabled()) return this.optOut();
    this.syncOrigin();
    if (!fs.existsSync(this.pendingFile)) return;
    try {
      const saved = JSON.parse(fs.readFileSync(this.pendingFile, 'utf8'));
      if (!saved.endpoint || saved.endpoint !== this.syncOrigin()) return this.clearPending();
      const draft = snapshot(saved);
      if (!draft || draft.hash === this.lastSentHash) return this.clearPending();
      this.report = { ...draft.data, sessionTag: this.sessionTag };
      return this.send();
    } catch { this.clearPending(); }
  }

  setStage(stage) {
    if (!this.enabled() || this.closing) return;
    this.syncOrigin();
    this.report.stage = { role: stage?.role, primary: stage?.primary };
  }

  record(entry, sample = false) {
    if (!this.enabled() || this.closing) return;
    this.syncOrigin();
    const row = cleanRow(entry);
    if (!sample && !row.event) return;
    if (sample && !Object.keys(row).some(k => k !== 'ts')) return;
    const rows = sample ? this.report.recentSamples : this.report.recentEvents;
    rows.push(row);
    if (rows.length > (sample ? 600 : 150)) rows.shift();
    if (row.event === 'WASAPI_STATUS') this.report.wasapiOk = row.wasapiOk;
    this.savePending(snapshot(this.report));
  }

  savePending(draft) {
    if (!this.origin || !draft || draft.hash === this.pendingHash) return;
    if (draft.hash === this.lastSentHash) {
      if (this.pendingHash) this.clearPending();
      return;
    }
    if (atomicJson(this.pendingFile, { endpoint: this.origin, ...draft.data })) {
      this.pendingHash = draft.hash;
    }
  }

  send(report, { timeoutMs = 4000 } = {}) {
    if (this.awaitingChoice()) return false;
    if (!this.enabled()) { this.optOut(); return false; }
    const endpoint = this.syncOrigin();
    if (!endpoint || this.closing) return false;
    const draft = snapshot(report ? { ...report, sessionTag: this.sessionTag } : this.report);
    if (!draft || draft.hash === this.lastSentHash) return false;
    this.savePending(draft);
    const last = this.queue.at(-1) || this.active;
    if (last?.generation === this.generation && last.hash === draft.hash) return this.latest;
    const job = { endpoint, ...draft, timeoutMs, generation: this.generation };
    this.latest = new Promise(resolve => { job.resolve = resolve; });
    this.queue.push(job);
    this.pump();
    return this.latest;
  }

  async pump() {
    if (this.active) return;
    while (this.queue.length) {
      const job = this.queue.shift();
      if (job.hash === this.lastSentHash || !this.enabled() || job.generation !== this.generation || job.endpoint !== this.endpoint()) {
        job.resolve(false);
        continue;
      }
      this.active = job;
      const controller = job.controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), job.timeoutMs);
      let ok = false;
      try {
        const aborted = new Promise(resolve => controller.signal.addEventListener('abort', () => resolve(null), { once: true }));
        const res = await Promise.race([aborted, this.fetch(job.endpoint, {
          method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
          body: job.body, signal: controller.signal
        })]);
        ok = !!res?.ok;
      } catch { /* pendência tratada abaixo */ }
      finally {
        clearTimeout(timer);
        this.active = null;
      }
      if (job.generation === this.generation && this.enabled() && job.endpoint === this.endpoint()) {
        if (ok) {
          this.lastSentHash = job.hash;
          atomicJson(this.hashFile, { endpoint: job.endpoint, lastSentHash: job.hash });
          // Uma resposta antiga não pode apagar o rascunho mais novo.
          if (this.pendingHash === job.hash) this.clearPending();
        } else if (!this.pendingHash) this.savePending(snapshot(this.report) || job);
      }
      job.resolve(ok && job.generation === this.generation);
    }
  }

  async flush(timeoutMs = 1500) {
    if (this.awaitingChoice()) return;
    if (!this.enabled()) return this.optOut();
    this.syncOrigin();
    this.send(undefined, { timeoutMs });
    this.closing = true;
    let timer;
    try {
      const deadline = new Promise(resolve => {
        timer = setTimeout(() => {
          // Guardar a versão mais recente antes de invalidar respostas tardias.
          this.savePending(snapshot(this.report));
          this.cancelUploads();
          resolve(false);
        }, timeoutMs);
      });
      await Promise.race([this.latest, deadline]);
    } finally {
      clearTimeout(timer);
      this.closing = false;
    }
  }
}

module.exports = { deriveReportsUrl, sanitizeReport, AutoTelemetry };
