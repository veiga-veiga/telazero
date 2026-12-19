'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

if (!process.versions.electron) {
  require('node:test')('Electron negocia vídeo sem AV1 com preferência legada e sem H.264', t => {
    const dir = fs.mkdtempSync(path.join(__dirname, 'rtc-codec-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const run = require('node:child_process').spawnSync(require('electron'),
      ['--user-data-dir=' + dir, __filename], { env, windowsHide: true, encoding: 'utf8', timeout: 20000 });
    if (run.error) throw run.error;
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /CODEC_OK/);
    console.log(run.stdout.trim());
  });
} else {
  const { app, BrowserWindow } = require('electron');
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false });
    await win.loadURL('data:text/html,<html></html>');
    const source = fs.readFileSync(path.join(__dirname, '../renderer/js/sdpUtils.js'), 'base64');
    const cases = await win.webContents.executeJavaScript(`(async () => {
      const { selectPreferredVideoCodecs, boostVideoSdp } = await import('data:text/javascript;base64,${source}');
      const results = [];
      for (const fallback of [false, true]) {
        const a = new RTCPeerConnection({ iceServers: [] });
        const b = new RTCPeerConnection({ iceServers: [] });
        const caps = RTCRtpSender.getCapabilities('video').codecs.filter(c =>
          !fallback || c.mimeType.toLowerCase() !== 'video/h264');
        const tx = a.addTransceiver('video', { direction: 'sendonly' });
        tx.setCodecPreferences(selectPreferredVideoCodecs(caps, 'av1'));
        const offer = await a.createOffer();
        offer.sdp = boostVideoSdp(offer.sdp, undefined, 'av1');
        await a.setLocalDescription(offer);
        await b.setRemoteDescription(offer);
        const rx = b.getTransceivers()[0];
        rx.direction = 'recvonly';
        rx.setCodecPreferences(selectPreferredVideoCodecs(RTCRtpReceiver.getCapabilities('video').codecs));
        const answer = await b.createAnswer();
        answer.sdp = boostVideoSdp(answer.sdp);
        await b.setLocalDescription(answer);
        await a.setRemoteDescription(answer);
        results.push({ fallback, supports: caps.some(c => /h264/i.test(c.mimeType)),
          descriptions: [a.localDescription.sdp, b.localDescription.sdp] });
        a.close();
        b.close();
      }
      return results;
    })()`);
    for (const { fallback, supports, descriptions } of cases) {
      for (const sdp of descriptions) {
        assert.doesNotMatch(sdp, /rtpmap:\d+ AV1/i);
        const pt = sdp.match(/m=video [1-9]\d* \S+ (\d+)/)[1];
        const first = sdp.match(new RegExp('a=rtpmap:' + pt + ' ([^/]+)'))[1];
        if (supports) assert.equal(first.toUpperCase(), 'H264');
        if (fallback) assert.doesNotMatch(sdp, /rtpmap:\d+ H264/i);
        console.log(fallback ? 'Fallback' : 'Padrão', first);
      }
    }
    console.log('CODEC_OK');
    app.exit(0);
  }).catch(err => { console.error(err); app.exit(1); });
}
