'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

if (!process.versions.electron) {
  require('node:test')('Barra superior no Electron: Compacto e retorno aos layouts completos', t => {
    const dir = fs.mkdtempSync(path.join(__dirname, 'titlebar-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = require('node:child_process').spawnSync(require('electron'),
      ['--user-data-dir=' + dir, __filename], { env, encoding: 'utf8', timeout: 20000, windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /TITLEBAR_OK/);
  });
} else {
  const { app, BrowserWindow } = require('electron');
  app.disableHardwareAcceleration();
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, frame: false, width: 1280, height: 100 });
    // Mesmo HTML e CSS, sem iniciar IPC, perfil, captura ou rede do produto.
    const read = file => fs.readFileSync(path.join(__dirname, '../renderer', file), 'utf8');
    const header = read('index.html').match(/<header class="titlebar">[\s\S]*?<\/header>/)[0];
    const html = '<!doctype html><style>' + read('styles/main.css') + '</style>' + header;
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<!doctype html><iframe style="border:0"></iframe>'));
    const run = js => win.webContents.executeJavaScript(js);
    await run(`const frame = document.querySelector('iframe');
      const doc = frame.contentDocument;
      doc.open(); doc.write(${JSON.stringify(html)}); doc.close(); true`);
    for (const [mode, width] of [['compact',320], ['sidebar',960], ['compact',350],
      ['studio',960], ['compact',349], ['sidebar',1280], ['studio',1280]]) {
      for (const host of [false, true]) {
        const rows = await run(`(() => {
          frame.width = ${width};
          doc.body.className = 'layout-${mode}';
          doc.querySelector('#connLabel').textContent = 'Reconectando...';
          const pill = doc.querySelector('#hostTopPill');
          pill.classList.toggle('hidden', !${host});
          pill.textContent = 'HOST :65535';
          doc.querySelectorAll('.layout-btn').forEach(b => b.classList.toggle('active', b.dataset.layout === '${mode}'));
          const bar = doc.querySelector('.titlebar').getBoundingClientRect();
          return [...doc.querySelectorAll('.brand-logo,.layout-btn,.win-btn')].map(b => {
            const r = b.getBoundingClientRect();
            return { id: b.id || b.textContent, x: r.left, end: r.right, w: r.width, h: r.height,
              fits: r.top >= bar.top && r.bottom <= bar.bottom && r.right <= bar.right &&
                b.scrollWidth <= b.clientWidth && b.scrollHeight <= b.clientHeight,
              visible: b.checkVisibility({visibilityProperty:true, opacityProperty:true}) };
          });
        })()`);
        const msg = mode + ' ' + width + ' host=' + host + JSON.stringify(rows);
        assert.deepEqual(rows.map(row => row.id), ['T', 'Barra Lateral', 'Studio Pro', 'Compacto',
          'btnDiagnosticsTop', 'btnSettingsTop', 'btnMinimize', 'btnMaximize', 'btnClose'], msg);
        let end = 0;
        for (const row of rows) {
          if (mode === 'compact' && row.id === 'btnMaximize') {
            assert.equal(row.visible, false, msg);
            assert.equal(row.w, 0, msg);
            continue;
          }
          assert.ok(row.visible && row.w > 0 && row.h > 0 && row.fits && row.x >= end, msg);
          end = row.end;
        }
        assert.ok(end <= width - 4, msg);
        console.log(mode, width, host, width - end);
      }
    }
    console.log('TITLEBAR_OK');
    app.exit(0);
  }).catch(err => { console.error(err); app.exit(1); });
}
