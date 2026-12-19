/**
 * VdoNinjaBridge (Opcional) — Ponte de compatibilidade com o ecossistema VDO.Ninja / OBS.
 *
 * O núcleo do telazero já usa WebRTC P2P direto com ACL estrita de Modo Privado no servidor próprio.
 * Este módulo utilitário gera URLs compatíveis com VDO.Ninja / OBS Browser Source caso o usuário
 * queira integrar uma transmissão pública ao OBS ou testar parâmetros do VDO.Ninja.
 */
export function buildVdoNinjaObsUrl({ streamId, quality = '1080p60', password = '' }) {
  const cleanId = String(streamId || 'telazero').replace(/[^a-zA-Z0-9_-]/g, '');
  const params = new URLSearchParams({
    view: cleanId,
    cleanoutput: '1',
    autostart: '1'
  });

  if (quality === '1080p60') {
    params.set('bitrate', '8000');
    params.set('fps', '60');
  } else if (quality === '1440p60') {
    params.set('bitrate', '12000');
    params.set('fps', '60');
  }

  if (password) {
    params.set('password', password);
  }

  return `https://vdo.ninja/?${params.toString()}`;
}
