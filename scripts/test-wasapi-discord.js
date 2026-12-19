'use strict';

const path = require('path');
const { execFile, spawn } = require('child_process');
const { resolveRootProcessGroups } = require('../electron/audioProcessHelper');

const EXE_PATH = path.join(__dirname, '..', 'native', 'wasapi-loopback', 'bin', 'wasapi-loopback.exe');

function getDiscordProcesses() {
  return new Promise((resolve, reject) => {
    const psCmd = "Get-CimInstance Win32_Process -Filter \"Name='Discord.exe'\" | Select-Object Name,ProcessId,ParentProcessId,CommandLine | ConvertTo-Json -Compress";
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psCmd], {
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true
    }, (err, stdout) => {
      if (err) return reject(err);
      const raw = (stdout || '').trim();
      if (!raw) return resolve([]);
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : [parsed];
      resolve(list.map((p) => ({
        name: p.Name,
        pid: Number(p.ProcessId),
        parentPid: Number(p.ParentProcessId),
        commandLine: String(p.CommandLine || '')
      })));
    });
  });
}

function measureWasapiRms(flag, pid, durationMs) {
  return new Promise((resolve) => {
    const child = spawn(EXE_PATH, [flag, String(pid)], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    });

    let sumSq = 0;
    let sampleCount = 0;
    let remainder = Buffer.alloc(0);

    child.stdout.on('data', (chunk) => {
      const buf = remainder.length > 0 ? Buffer.concat([remainder, chunk]) : chunk;
      const usable = buf.length - (buf.length % 4);
      remainder = buf.subarray(usable);
      for (let i = 0; i < usable; i += 4) {
        const s = buf.readFloatLE(i);
        if (Number.isFinite(s)) {
          sumSq += s * s;
          sampleCount++;
        }
      }
    });

    const timer = setTimeout(() => {
      try {
        child.stdin.end();
        child.kill();
      } catch { /* ignore */ }
    }, durationMs);

    child.on('exit', () => {
      clearTimeout(timer);
      const rms = sampleCount > 0 ? Math.sqrt(sumSq / sampleCount) : 0;
      const dbfs = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
      resolve({ rms, dbfs, sampleCount });
    });
  });
}

async function main() {
  const procs = await getDiscordProcesses();
  if (procs.length === 0) {
    console.log('Nenhum processo Discord.exe encontrado.');
    process.exit(1);
  }

  console.log('=== Processos Discord.exe ativos ===');
  for (const p of procs) {
    const cmdSnippet = p.commandLine.length > 120 ? `${p.commandLine.slice(0, 120)}...` : p.commandLine;
    console.log(`PID=${p.pid} | ParentPID=${p.parentPid} | Cmd=${cmdSnippet}`);
  }

  const groups = resolveRootProcessGroups(procs);
  const discordGroup = groups.find((g) => g.name.toLowerCase() === 'discord.exe');
  const rootPid = discordGroup.rootPid;
  console.log(`\nrootPid escolhido por resolveRootProcessGroups: ${rootPid} (total=${discordGroup.processCount} procs)`);

  console.log('\n=== Teste (a): --include-pid ' + rootPid + ' (2000ms) ===');
  const inc = await measureWasapiRms('--include-pid', rootPid, 2000);
  console.log(`RMS=${inc.rms.toFixed(6)} | dBFS=${Number.isFinite(inc.dbfs) ? inc.dbfs.toFixed(2) : '-Inf'} | samples=${inc.sampleCount}`);

  console.log('\n=== Teste (b): --exclude-pid ' + rootPid + ' (2000ms) ===');
  const exc = await measureWasapiRms('--exclude-pid', rootPid, 2000);
  const statusB = exc.rms > 0.002 ? 'VAZANDO' : 'SILENCIADO';
  console.log(`RMS=${exc.rms.toFixed(6)} | dBFS=${Number.isFinite(exc.dbfs) ? exc.dbfs.toFixed(2) : '-Inf'} | samples=${exc.sampleCount} | status=${statusB}`);

  if (exc.rms > 0.002) {
    console.log('\n=== Som vazando no rootPid! Testando demais PIDs Discord.exe (1500ms cada) ===');
    const others = procs.filter((p) => p.pid !== rootPid);
    const silencedBy = [];
    for (const p of others) {
      const res = await measureWasapiRms('--exclude-pid', p.pid, 1500);
      const st = res.rms <= 0.002 ? 'SILENCIOU' : 'VAZANDO';
      console.log(`PID=${p.pid} (Parent=${p.parentPid}): RMS=${res.rms.toFixed(6)} dBFS=${Number.isFinite(res.dbfs) ? res.dbfs.toFixed(2) : '-Inf'} -> ${st}`);
      if (res.rms <= 0.002) silencedBy.push(p.pid);
    }
    console.log(`PIDs que zeraram o áudio: ${silencedBy.length > 0 ? silencedBy.join(', ') : 'nenhum'}`);
  }
}

main().catch((err) => {
  console.error('Erro no diagnóstico:', err);
  process.exit(1);
});
