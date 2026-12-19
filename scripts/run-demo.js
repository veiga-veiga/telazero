'use strict';

/**
 * Script de demonstração local para Antigravity / testes em 1 único PC:
 * Sobe o servidor de presença/sinalização e abre 3 instâncias isoladas do telazero
 * (Rafael_PC, Lucas_GG e Ana_C) para testar Modo Privado invisível, adição de amigos e WebRTC P2P.
 */

const { spawn } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const electronBin = require('electron');

console.log('[Demo] Iniciando servidor de presença e sinalização na porta 8787...');
const serverProc = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
  cwd: ROOT,
  stdio: 'inherit'
});

const children = [serverProc];

function launchProfile(profile, delayMs) {
  setTimeout(() => {
    console.log(`[Demo] Abrindo instância "${profile}"...`);
    const child = spawn(
      electronBin,
      ['.', `--profile=${profile}`, `--autoname=${profile}`, '--server=ws://127.0.0.1:8787'],
      { cwd: ROOT, stdio: 'inherit' }
    );
    children.push(child);
  }, delayMs);
}

launchProfile('Rafael_PC', 1000);
launchProfile('Lucas_GG', 2000);
launchProfile('Ana_C', 3000);

function shutdown() {
  console.log('\n[Demo] Encerrando servidor e instâncias...');
  for (const proc of children) {
    try { proc.kill(); } catch { /* ignore */ }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
