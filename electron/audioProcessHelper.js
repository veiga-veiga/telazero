'use strict';

const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');

/**
 * Processos de aplicativos de chamada/voz conhecidos que causam eco
 * quando capturados junto ao áudio geral do sistema.
 */
const KNOWN_CALL_APPS = new Set([
  'discord.exe',
  'discordptb.exe',
  'discordcanary.exe',
  'teams.exe',
  'ms-teams.exe',
  'zoom.exe',
  'ts3client_win64.exe',
  'ts3client_win32.exe',
  'teamspeak.exe',
  'skype.exe',
  'telegram.exe',
  'whatsapp.exe',
  'slack.exe',
  'mumble.exe',
  'guilded.exe'
]);

const IGNORED_SYSTEM_PROCS = new Set([
  'svchost.exe', 'system', 'registry', 'smss.exe', 'csrss.exe', 'wininit.exe',
  'services.exe', 'lsass.exe', 'dwm.exe', 'conhost.exe', 'runtimebroker.exe'
]);

/**
 * Agrupa processos por executável e encontra o PID raiz real na árvore:
 * o processo cujo parentPid não pertence ao mesmo executável.
 * Se houver mais de uma raiz, escolhe a que possui mais descendentes.
 */
function resolveRootProcessGroups(processRows, knownCallApps = KNOWN_CALL_APPS) {
  const byExe = new Map();

  for (const row of processRows || []) {
    if (!row || !row.name) continue;
    const pid = Number(row.pid);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const parentPid = Number(row.parentPid) || 0;
    const lower = String(row.name).toLowerCase();
    if (IGNORED_SYSTEM_PROCS.has(lower)) continue;

    if (!byExe.has(lower)) {
      byExe.set(lower, {
        name: row.name,
        lower,
        rows: []
      });
    }
    byExe.get(lower).rows.push({ pid, parentPid, hasParent: Number.isInteger(row.parentPid) && row.parentPid >= 0 });
  }

  const results = [];
  for (const group of byExe.values()) {
    const pidSet = new Set(group.rows.map((r) => r.pid));
    const childrenMap = new Map();
    for (const r of group.rows) {
      if (!childrenMap.has(r.parentPid)) childrenMap.set(r.parentPid, []);
      childrenMap.get(r.parentPid).push(r.pid);
    }

    const roots = group.rows.filter((r) => !pidSet.has(r.parentPid));
    const countDescendants = (startPid) => {
      let count = 0;
      const queue = [startPid];
      const visited = new Set([startPid]);
      while (queue.length > 0) {
        const curr = queue.shift();
        const kids = childrenMap.get(curr) || [];
        for (const k of kids) {
          if (!visited.has(k)) {
            visited.add(k);
            count++;
            queue.push(k);
          }
        }
      }
      return count;
    };

    let rootPid;
    if (roots.length === 1) {
      rootPid = roots[0].pid;
    } else if (roots.length > 1) {
      roots.sort((a, b) => {
        const diff = countDescendants(b.pid) - countDescendants(a.pid);
        return diff !== 0 ? diff : a.pid - b.pid;
      });
      rootPid = roots[0].pid;
    } else {
      rootPid = Math.min(...group.rows.map((r) => r.pid));
    }

    const pids = group.rows.map((r) => r.pid);
    results.push({
      name: group.name,
      pid: rootPid,
      pids,
      rootPid,
      verifiedRoot: roots.length === 1 && group.rows.every(r => r.hasParent) &&
        countDescendants(rootPid) === group.rows.length - 1,
      processCount: pids.length,
      isCallApp: knownCallApps.has(group.lower)
    });
  }

  return results;
}

class AudioProcessHelper {
  constructor(projectRoot) {
    this.projectRoot = projectRoot;
    const devExePath = path.join(projectRoot, 'native', 'wasapi-loopback', 'bin', 'wasapi-loopback.exe');
    const unpackedExePath = devExePath.includes('app.asar')
      ? devExePath.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1')
      : devExePath;
    this.helperExePath = fs.existsSync(unpackedExePath) ? unpackedExePath : devExePath;
    this.activeProc = null;
    this.generation = 0;
    this.spawn = spawn;
  }

  isNativeHelperAvailable() {
    return process.platform === 'win32' && fs.existsSync(this.helperExePath);
  }

  getHelperInfo() {
    return {
      platform: process.platform,
      available: this.isNativeHelperAvailable(),
      exePath: this.helperExePath,
      buildCommand: 'npm run build:audio-helper'
    };
  }

  /**
   * Lista processos ativos no Windows agrupados por nome de executável,
   * resolvendo o PID raiz real da árvore via Win32_Process (fallback para tasklist).
   */
  listRunningApps() {
    return new Promise((resolve) => {
      if (process.platform !== 'win32') {
        resolve({ supported: false, callApps: [], otherApps: [] });
        return;
      }

      const psCmd = 'Get-CimInstance Win32_Process | Select-Object Name,ProcessId,ParentProcessId | ConvertTo-Json -Compress';
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true
      }, (psErr, psStdout) => {
        if (!psErr && psStdout && psStdout.trim()) {
          try {
            const parsed = JSON.parse(psStdout.trim());
            const list = Array.isArray(parsed) ? parsed : [parsed];
            const rows = list.map((item) => ({
              name: item.Name,
              pid: item.ProcessId,
              parentPid: item.ParentProcessId
            }));
            const all = resolveRootProcessGroups(rows, KNOWN_CALL_APPS)
              .sort((a, b) => a.name.localeCompare(b.name));
            const callApps = all.filter((item) => item.isCallApp);
            const otherApps = all.filter((item) => !item.isCallApp).slice(0, 80);
            resolve({ supported: true, source: 'Win32_Process', callApps, otherApps });
            return;
          } catch {
            // fallback para tasklist abaixo
          }
        }

        execFile('tasklist', ['/FO', 'CSV', '/NH'], { timeout: 4000, maxBuffer: 2 * 1024 * 1024 }, (err, stdout) => {
          if (err || !stdout) {
            resolve({ supported: true, callApps: [], otherApps: [], error: err ? err.message : 'Sem saída' });
            return;
          }

          const rows = [];
          const lines = stdout.split(/\r?\n/).filter(Boolean);
          for (const line of lines) {
            const match = line.match(/^"([^"]+)","(\d+)"/);
            if (!match) continue;
            rows.push({ name: match[1], pid: Number(match[2]), parentPid: 0 });
          }

          const all = resolveRootProcessGroups(rows, KNOWN_CALL_APPS)
            .sort((a, b) => a.name.localeCompare(b.name));
          const callApps = all.filter((item) => item.isCallApp);
          const otherApps = all.filter((item) => !item.isCallApp).slice(0, 80);
          resolve({ supported: true, source: 'tasklist', callApps, otherApps });
        });
      });
    });
  }

  /**
   * Inicia captura nativa WASAPI Process Loopback (Windows 10 build 20348+ / Windows 11).
   * - mode: 'exclude' -> captura áudio do PC EXCLUINDO a árvore do PID alvo (ex: Discord.exe)
   * - mode: 'include' -> captura áudio SOMENTE da árvore do PID alvo (ex: um jogo ou navegador)
   * Emite buffers PCM Float32 48kHz stereo via callback `onPcmChunk`.
   */
  async startLoopback({ mode, processName }, onPcmChunk, onStatus) {
    this.stopLoopback();

    const generation = this.generation;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await this._startAttempt({ mode, processName }, generation, onPcmChunk, onStatus);
      if (generation !== this.generation) return { ok: false, reason: 'cancelled' };
      if (result.reason !== 'invalid_pid' || attempt === 1) return result;
    }
  }

  async _startAttempt({ mode, processName }, generation, onPcmChunk, onStatus) {
    const fail = (state, message, errorCode) => {
      const status = { ok: false, state, reason: state, mode, message, errorCode };
      onStatus?.(status);
      return status;
    };
    if (!this.isNativeHelperAvailable()) {
      return fail('missing_helper', 'Helper WASAPI indisponível.');
    }
    if (!['exclude', 'include'].includes(mode)) return fail('invalid_mode', 'Modo WASAPI inválido.');
    const apps = await this.listRunningApps();
    if (generation !== this.generation) return { ok: false, reason: 'cancelled' };
    const name = String(processName || '').toLowerCase();
    const target = [...(apps.callApps || []), ...(apps.otherApps || [])]
      .find(item => item.name.toLowerCase() === name);
    if (!target) return fail('invalid_pid', 'Processo WASAPI ausente ou sem seleção.');
    if (apps.source !== 'Win32_Process' || !target.verifiedRoot) {
      return fail('unverified_root', 'Não foi possível confirmar uma única árvore do aplicativo. Atualize a lista de processos.');
    }
    const numericPid = target.rootPid;
    if (!Number.isSafeInteger(numericPid) || numericPid <= 0) {
      return fail('invalid_pid', 'PID raiz inválido.');
    }
    let child;
    try {
      child = this.spawn(this.helperExePath, ['--' + mode + '-pid', String(numericPid)], {
        stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
      });
    } catch (err) {
      return fail('spawn_error', 'Falha ao executar o helper WASAPI.', err.code);
    }
    this.activeProc = child;
    return new Promise(resolve => {
      let ready = false;
      let ended = false;
      let buffer = '';
      const finish = (state, code) => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        if (this.activeProc === child) {
          this.activeProc = null;
          this.cancelCapture = null;
        }
        if (state !== 'exited') {
          try { child.kill(); } catch { /* já encerrado */ }
        }
        if (state === 'stopped') {
          onStatus?.({ ok: true, state, mode });
          resolve({ ok: false, reason: 'cancelled' });
        } else {
          resolve(fail(state, ready ? 'A captura WASAPI foi interrompida.' : 'Falha ao iniciar a captura WASAPI.', code));
        }
      };
      this.cancelCapture = () => finish('stopped');
      const timer = setTimeout(() => finish('startup_timeout'), 8000);
      child.on('error', err => finish('spawn_error', err.code));
      child.once('exit', code => finish('exited', code));
      child.stdout.on('error', err => finish('pipe_error', err.code));
      child.stderr.on('error', err => finish('pipe_error', err.code));
      child.stdout.on('data', chunk => {
        if (ready && !ended && chunk.length) onPcmChunk?.(chunk);
      });
      // O binário só imprime esta linha depois de IAudioClient::Start retornar sucesso.
      const marker = '[wasapi-loopback] Capturando (' + mode + ' PID ' + numericPid + ') em 48kHz stereo Float32...';
      child.stderr.on('data', chunk => {
        if (ended) return;
        buffer += chunk.toString('utf8');
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop();
        for (const line of lines) {
          if (!line.trim()) continue;
          if (!ready && /invalid_pid|PID inv[aá]lido/i.test(line)) return finish('invalid_pid');
          if (line.trim() !== marker || ready) {
            return finish('helper_error', line.match(/0x[\da-f]{8}/i)?.[0]);
          }
          ready = true;
          clearTimeout(timer);
          onStatus?.({ ok: true, state: 'running', mode, rootPid: numericPid, processName });
          resolve({ ok: true, rootPid: numericPid });
        }
        if (buffer.length > 4096) finish('helper_error');
      });
    });
  }

  stopLoopback() {
    this.generation++;
    this.cancelCapture?.();
  }
}

module.exports = { AudioProcessHelper, KNOWN_CALL_APPS, resolveRootProcessGroups };
