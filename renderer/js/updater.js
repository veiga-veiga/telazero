const byId = id => document.getElementById(id);
const check = byId('checkUpdates');
const feedback = byId('updateFeedback');
const banner = byId('updateBanner');
const action = byId('updateAction');
const progress = byId('updateProgress');
const details = byId('releaseNotes');
const api = window.updates;
let manual = false;

const messages = {
  checking: 'Verificando…',
  current: 'Você já está na versão mais recente',
  available: 'Nova versão disponível',
  downloading: 'Baixando atualização',
  ready: 'Atualização pronta',
  installing: 'Reiniciando…',
  dev: 'Atualizações desativadas em desenvolvimento',
  error: 'Não foi possível verificar. Confira a conexão ou tente mais tarde.'
};

function render({ phase, portable, version, notes, percent, failed }) {
  const label = failed ? 'Falha na operação. Tente novamente.' : messages[phase];
  check.disabled = ['checking', 'downloading', 'installing'].includes(phase);
  if (manual) feedback.textContent = label || '';
  banner.hidden = !['available', 'downloading', 'ready'].includes(phase);
  if (banner.hidden) return;

  const downloading = phase === 'downloading';
  const ready = phase === 'ready';
  byId('updateTitle').textContent = label + ' · ' + version + (downloading ? ' · ' + percent + '%' : '');
  progress.hidden = !downloading;
  progress.value = percent || 0;
  details.hidden = !notes || downloading;
  details.querySelector('div').textContent = notes || '';
  action.hidden = downloading;
  action.textContent = portable ? 'Abrir release no GitHub' : ready ? 'Reiniciar e atualizar' : 'Baixar atualização';
  action.onclick = () => (portable ? api.openRelease : ready ? api.install : api.download)()
    .catch(() => { byId('updateTitle').textContent = 'Falha na operação. Tente novamente.'; });
}

api.onStatus(render);
check.onclick = async () => {
  manual = true;
  try { render(await api.check()); }
  catch { render({ phase: 'error' }); }
};
