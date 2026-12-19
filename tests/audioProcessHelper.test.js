'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveRootProcessGroups } = require('../electron/audioProcessHelper');

test('resolveRootProcessGroups escolhe o PID raiz real mesmo quando há PID filho numericamente menor', () => {
  const rows = [
    { name: 'Discord.exe', pid: 4120, parentPid: 14820 }, // filho com PID menor que a raiz
    { name: 'Discord.exe', pid: 14820, parentPid: 1024 }, // raiz real (pai é explorer.exe)
    { name: 'Discord.exe', pid: 15100, parentPid: 14820 },
    { name: 'Discord.exe', pid: 15300, parentPid: 15100 }
  ];

  const groups = resolveRootProcessGroups(rows);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].name, 'Discord.exe');
  assert.equal(groups[0].rootPid, 14820);
  assert.equal(groups[0].pid, 14820);
  assert.equal(groups[0].processCount, 4);
  assert.equal(groups[0].isCallApp, true);
  assert.deepEqual(groups[0].pids, [4120, 14820, 15100, 15300]);
});

test('resolveRootProcessGroups escolhe a raiz com maior número de descendentes quando há múltiplas raízes', () => {
  const rows = [
    // Raiz A (PID 2000) com 1 descendente
    { name: 'Discord.exe', pid: 2000, parentPid: 900 },
    { name: 'Discord.exe', pid: 2005, parentPid: 2000 },
    // Raiz B (PID 8000) com 3 descendentes
    { name: 'Discord.exe', pid: 8000, parentPid: 900 },
    { name: 'Discord.exe', pid: 8010, parentPid: 8000 },
    { name: 'Discord.exe', pid: 8020, parentPid: 8000 },
    { name: 'Discord.exe', pid: 8030, parentPid: 8020 },
    // Outro app comum
    { name: 'notepad.exe', pid: 5000, parentPid: 900 }
  ];

  const groups = resolveRootProcessGroups(rows);
  const discord = groups.find((g) => g.name === 'Discord.exe');
  const notepad = groups.find((g) => g.name === 'notepad.exe');

  assert.ok(discord);
  assert.equal(discord.rootPid, 8000);
  assert.equal(discord.processCount, 6);
  assert.equal(discord.isCallApp, true);

  assert.ok(notepad);
  assert.equal(notepad.rootPid, 5000);
  assert.equal(notepad.isCallApp, false);
});

const { AudioProcessHelper } = require('../electron/audioProcessHelper');
const { EventEmitter } = require('node:events');

function mockCapture(rows, source = 'Win32_Process') {
  const helper = new AudioProcessHelper('.');
  helper.isNativeHelperAvailable = () => true;
  helper.listRunningApps = async () => ({ source, callApps: resolveRootProcessGroups(rows), otherApps: [] });
  return helper;
}

const root = { name: 'Discord.exe', pid: 222, parentPid: 19 };
const exclude = { mode: 'exclude', pid: 222, processName: 'Discord.exe' };

test('C05: tasklist, múltiplas raízes e alvo ausente impedem captura de exclusão', async () => {
  for (const [rows, source, reason] of [
    [[root], 'tasklist', 'unverified_root'],
    [[root, { ...root, pid: 333 }], 'Win32_Process', 'unverified_root'],
    [[], 'Win32_Process', 'invalid_pid']
  ]) {
    const helper = mockCapture(rows, source);
    helper.spawn = () => assert.fail('Não deveria iniciar captura');
    const res = await helper.startLoopback(exclude);
    assert.equal(res.ok, false);
    assert.equal(res.reason, reason);
    assert.equal(helper.activeProc, null);
  }
});

test('I06: WASAPI só libera PCM após confirmação nativa e distingue error, stderr e exit', async () => {
  for (const scenario of ['error','stderr','exit','ready']) {
    const helper = mockCapture([root, { ...root, pid: 100, parentPid: 222 }]);
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {}
    });
    helper.spawn = (_, args) => {
      assert.deepEqual(args, ['--exclude-pid', '222']);
      return child;
    };
    const states = [], pcm = [];
    const started = helper.startLoopback(exclude, chunk => pcm.push(chunk), status => states.push(status));
    await new Promise(resolve => setImmediate(resolve));
    child.stdout.emit('data', Buffer.alloc(8));
    assert.equal(pcm.length, 0);
    assert.equal(states.length, 0);
    if (scenario === 'error') child.emit('error', Object.assign(new Error(), { code: 'ENOENT' }));
    if (scenario === 'stderr') child.stderr.emit('data', 'Ativacao WASAPI falhou: 0x80070005\n');
    if (scenario === 'exit') child.emit('exit', 7);
    if (scenario === 'ready') {
      child.stderr.emit('data', '[wasapi-loopback] Capturando ');
      child.stderr.emit('data', '(exclude PID 222) em 48kHz stereo Float32...\r\n');
      child.stdout.emit('data', Buffer.alloc(8));
      assert.equal(pcm.length, 1);
      child.emit('exit', 1);
    }
    assert.equal((await started).ok, scenario === 'ready');
    assert.equal(states.at(-1).ok, false);
    assert.equal(helper.activeProc, null);
  }
});

test('I08: erro de captura desfaz a transmissão antes de anunciar a live', async () => {
  const path = require('node:path');
  const src = require('node:fs').readFileSync(path.join(__dirname, '../renderer/js/app.js'), 'utf8');
  const code = src.slice(src.indexOf('async function confirmAndStartBroadcast'), src.indexOf('function stopOwnBroadcast'));
  const calls = [];
  const context = {
    el: new Proxy({ btnStartBroadcastConfirm: {} }, { get: (obj, key) => obj[key] || {} }),
    state: { selectedSourceId: 'display' },
    window: { ninjaAPI: { updateProfile: async () => {} } },
    normalizeVideoCodec: (await import('../renderer/js/sdpUtils.js')).normalizeVideoCodec,
    buildQualityKey: () => '1080p60',
    rtc: {
      async startLocalBroadcast() { throw new Error('WASAPI'); },
      stopLocalBroadcast() { calls.push('stop'); }
    },
    signaling: { send() { calls.push('sent'); } },
    diagnostics: { recordEvent(level, name) { calls.push(name); } },
    clearInterval, showToast() {}
  };
  require('node:vm').runInNewContext(code, context);
  await context.confirmAndStartBroadcast();
  assert.deepEqual(calls, ['stop', 'BROADCAST_START_FAILED']);
  assert.equal(context.el.btnStartBroadcastConfirm.disabled, false);
});

for (const mode of ['include', 'exclude']) test('WASAPI ' + mode + ' resolve novamente após invalid_pid', async () => {
  const helper = mockCapture([]);
  let reads = 0;
  helper.listRunningApps = async () => ({
    source: 'Win32_Process', callApps: resolveRootProcessGroups([{ ...root, pid: 400 + ++reads }])
  });
  const pids = [];
  helper.spawn = (_, args) => {
    pids.push(args[1]);
    const child = Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {}
    });
    setImmediate(() => child.stderr.emit('data', reads === 1 ? 'PID invalido.\n' :
      '[wasapi-loopback] Capturando (' + mode + ' PID 402) em 48kHz stereo Float32...\n'));
    return child;
  };
  const result = await helper.startLoopback({ ...exclude, mode, pid: 0 });
  assert.equal(result.rootPid, 402);
  assert.deepEqual(pids, ['401', '402']);
  helper.stopLoopback();
});
