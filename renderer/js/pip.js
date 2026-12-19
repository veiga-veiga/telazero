export function createPip(local, remote, controls, swap, toggle, report) {
  let active = false, inverted = false, folded = false, narrow = false;
  let watching = false;
  local.muted = true;
  local.playsInline = true;

  function render() {
    const mini = inverted ? remote : local;
    for (const video of [local, remote]) {
      const small = active && video === mini;
      video.classList.toggle('pip-mini', small);
      video.classList.toggle('hidden', small ? folded : video === local ? !local.srcObject : !watching);
    }
    controls.classList.toggle('hidden', !active);
    controls.classList.toggle('folded', folded);
    const label = inverted ? 'Colega' : 'Sua tela';
    swap.firstElementChild.textContent = label;
    swap.setAttribute('aria-label', 'Mostrar no palco: ' + label);
    toggle.textContent = folded ? label + ' ↗' : '−';
    toggle.setAttribute('aria-expanded', String(!folded));
    toggle.title = folded ? 'Expandir miniatura' : 'Recolher miniatura';
    report({ role: active ? 'both' : watching ? 'viewer' : local.srcObject ? 'broadcaster' : 'idle',
      primary: watching && !inverted ? 'viewer' : 'broadcaster' });
  }

  swap.onclick = () => { if (active && !folded) { inverted = !inverted; render(); } };
  toggle.onclick = () => { if (active) { folded = !folded; render(); } };
  return (stream, watch, compact) => {
    watching = watch;
    if (local.srcObject !== stream) local.srcObject = stream;
    if (!watching) remote.srcObject = null;
    const both = Boolean(stream && watching);
    if (!both || !active) inverted = false;
    if (!both || !active || (compact && !narrow)) folded = both && compact;
    narrow = compact;
    active = both;
    render();
  };
}
