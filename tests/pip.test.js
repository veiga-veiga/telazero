'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

if (!process.versions.electron) {
  require('node:test')('PiP no Electron: ativar, alternar, recolher, expandir e sair', t => {
    const dir = fs.mkdtempSync(path.join(__dirname, 'pip-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = require('node:child_process').spawnSync(require('electron'),
      ['--user-data-dir=' + dir, __filename], { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /PIP_OK/);
  });
} else {
  const { app, BrowserWindow } = require('electron');
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, frame: false, width: 1280, height: 720 });
    const read = file => fs.readFileSync(path.join(__dirname, '../renderer', file), 'utf8');
    const stage = read('index.html').split('<div id="videoFrame"')[1].split('<div id="videoPlaceholder"')[0];
    const html = '<style>' + read('styles/main.css') + '</style><div id="videoFrame"' + stage + '</div>';
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const source = Buffer.from(read('js/pip.js')).toString('base64');
    const states = await win.webContents.executeJavaScript(`(async () => {
      const { createPip } = await import('data:text/javascript;base64,${source}');
      const l = localPreviewVideo, r = remoteVideo, a = new MediaStream(), b = new MediaStream();
      const sync = createPip(l,r,pipControls,pipSwap,pipToggle,() => {});
      const small = v => v.classList.contains('pip-mini') && v.checkVisibility();
      r.srcObject = b;
      sync(a,true,false);
      const result = [small(l), l.muted, l.playsInline, l.srcObject === a];
      pipSwap.click();
      result.push(small(r), pipSwap.textContent === 'Colega', r.srcObject === b);
      pipToggle.click();
      result.push(!r.checkVisibility(), pipToggle.checkVisibility());
      pipToggle.click();
      result.push(small(r));
      pipSwap.click();
      result.push(small(l));
      sync(null,true,false);
      result.push(l.srcObject === null, !pipControls.checkVisibility(), r.checkVisibility());
      sync(a,true,true);
      result.push(!l.checkVisibility(), pipToggle.checkVisibility());
      pipToggle.click();
      result.push(small(l));
      sync(a,false,true);
      result.push(r.srcObject === null, l.checkVisibility(), !pipControls.checkVisibility());
      return result;
    })()`);
    assert.ok(states.every(Boolean), JSON.stringify(states));
    const page = path.join(app.getPath('userData'), 'stage.html');
    fs.writeFileSync(page, '<!doctype html>');
    await win.loadFile(page);
    const applied = await win.webContents.executeJavaScript(`(async () => {
      const { configureVideoSender } = await import('../../renderer/js/webrtcManager.js');
      const { resolveQualityPreset, resolveStreamProfile } = await import('../../renderer/js/sdpUtils.js');
      const canvas = document.createElement('canvas');
      canvas.width = 2560;
      canvas.height = 1080;
      const media = canvas.captureStream(60);
      const pc = new RTCPeerConnection({ iceServers: [] });
      const sender = pc.addTrack(media.getVideoTracks()[0], media);
      await configureVideoSender(sender, resolveQualityPreset('1080p60'), resolveStreamProfile('gaming'));
      await pc.setLocalDescription(await pc.createOffer());
      const p = sender.getParameters();
      pc.close();
      media.getTracks().forEach(t => t.stop());
      return [p.encodings[0].maxFramerate, p.encodings[0].maxBitrate, p.degradationPreference];
    })()`);
    assert.deepEqual(applied, [60, 8000000, 'balanced']);
    console.log('PIP_OK');
    app.exit(0);
  }).catch(err => { console.error(err); app.exit(1); });
}
