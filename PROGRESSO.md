# Progresso — TelaZero v1.1.0

## Etapa 1 — Eliminação de Tela Preta / `sentFps 0` / Loop de `ICE_FAILED`

### Diagnóstico do Teste Externo (Veiga <-> Rafael)
- Candidatos ICE (`rtc_ice`) que chegavam antes de `setRemoteDescription` (ou antes da criação do `RTCPeerConnection` / slot) eram descartados silenciosamente no `catch`, causando falha de conectividade P2P (`ICE_FAILED` / `sentFps 0` / tela preta).
- `_waitForReadyVideoFrame` resolvia positivamente por timeout (2500ms) mesmo sem nenhum frame real de vídeo, promovendo um slot standby morto no Hot-Swap e resultando em tela preta.
- `pc.onconnectionstatechange` disparava Hot-Swap imediatamente ao entrar em `disconnected`, derrubando conexões em oscilações momentâneas.

### O que foi feito na Etapa 1
1. **`renderer/js/webrtcManager.js`**:
   - Adicionados `stun:stun2.l.google.com:19302` e `stun:stun.cloudflare.com:3478` em `DEFAULT_ICE_SERVERS`.
   - Implementada fila de candidatos ICE pendentes (`pendingOutboundIce` por `viewerKey` e `pendingInboundIce` por `slot`) com drenagem imediata após `setRemoteDescription` (`rtc_answer` e `_handleIncomingOffer`) e limpeza ao fechar peers/slots (`_closeOutboundPeer`, `_closeInboundSlot`, `stopLocalBroadcast`, `stopWatching`).
   - Corrigido `_waitForReadyVideoFrame(stream, pc, timeoutMs = 6000)` para rejeitar (`HOTSWAP_ABORTED_NO_FRAME`) quando estourar o timeout ou quando `pc.connectionState` for `failed`/`closed`, abortando o Hot-Swap via `_abortHotSwap(...)` em vez de promover slot sem frame.
   - Adicionado grace period de `2500ms` para `disconnected` em `pc.onconnectionstatechange` do viewer; `failed` continua disparando Hot-Swap imediatamente.
   - Registrados eventos de diagnóstico `ICE_CANDIDATE_QUEUED` (sem spam por candidato) e `HOTSWAP_ABORTED_NO_FRAME`.
2. **`tests/webrtcIceAndHotSwap.test.mjs`**:
   - Adicionados testes unitários validando enfileiramento/drenagem de candidatos ICE antes de `setRemoteDescription` e aborto do Hot-Swap quando não há frame de vídeo dentro do timeout.
   - `npm.cmd test`: 22/22 testes passando.

## Etapa 2 — Árvore de Processos WASAPI (PID Raiz Real) + Validação Real Discord

### O que foi feito na Etapa 2
1. **`electron/audioProcessHelper.js`**:
   - Substituída a heurística de "menor PID numérico" pela função pura e exportada `resolveRootProcessGroups(processRows, knownCallApps)`, que encontra o PID raiz real na árvore de processos (processo cujo `parentPid` não pertence ao mesmo executável; em múltiplas raízes, escolhe a de maior número de descendentes).
   - `listRunningApps()` passou a consultar `Win32_Process` via PowerShell (`Name`, `ProcessId`, `ParentProcessId`), mantendo fallback para `tasklist` apenas se o PowerShell falhar.
   - `startLoopback({ mode, pid, processName })` agora resolve o `rootPid` vivo atual quando `processName` é informado e reporta `mode`, `processName` e `rootPid` no `onStatus`.
2. **`renderer/js/app.js`, `renderer/js/webrtcManager.js`, `renderer/js/audioMixer.js`**:
   - Dropdown de apps exibe `${app.name} (PID raiz ${rootPid} · ${procCount} procs)`.
   - `wasapiProcessName` é repassado junto com `wasapiPid` até `startWasapiLoopback` e registrado no evento `BROADCAST_STARTED`.
3. **`tests/audioProcessHelper.test.js`**:
   - Adicionados 2 testes unitários cobrindo PID filho menor que o PID raiz e múltiplas raízes.
4. **Validação Real com Discord (`scripts/test-wasapi-discord.js`)**:
   - Processo raiz real identificado: `PID=24636` (enquanto filhos incluíam `7236` AudioService e `7916` renderer, provando por que a heurística de menor PID falhava).
   - `--include-pid 24636`: `RMS=0.016395` (`-35.71 dBFS`) — áudio do jukebox capturado.
   - `--exclude-pid 24636`: `RMS=0.000000` (`-Inf dBFS`) — áudio do Discord 100% silenciado.
   - `npm.cmd test`: 24/24 testes passando.

## Etapa 3 - v3.5.1 + publicacao Google Drive
- package.json 3.5.1, script publish:drive, scripts/publish-drive.js criado (teste existente captureFlags atualizado para 3.5.1).
- rclone 1.76.1 instalado via winget; npm test 24/24; dist:win gerou telazero 3.5.1.exe (105,4 MB); dist/VERSAO.txt gerado.
- PENDENTE: OAuth do remote gdrive (aguardando autorizacao no navegador). Depois: npm.cmd run publish:drive.

## Etapa 3B — Limpeza rclone e Build Final v3.5.1
- **v3.5.1 compilada com sucesso**: inclui correções de ícones CSS, fila de candidatos ICE + HotSwap seguro + STUN Cloudflare, e exclusão real do Discord via árvore de PID raiz comprovada em `0.000000` RMS (`dist/telazero 3.5.1.exe`, 105,4 MB, `wasapi-loopback.exe` embutido).
- **`rclone` removido por decisão do usuário**: `rclone` desinstalado via `winget`, `scripts/publish-drive.js` e chave `"publish:drive"` removidos. O upload será feito manualmente na pasta `"telazero - Downloads"` do Google Drive.
- **Testes:** `npm.cmd test` 24/24 passando.
- **Próximo passo:** novo teste externo entre duas casas (Veiga <-> Rafael).

## Etapa 5A — v3.6.0, relatórios automáticos transparentes

- Versão 3.6.0 nos manifestos e na asserção de versão. A exportação manual continua disponível. O painel de Diagnóstico permite desligar o envio automático, habilitado por padrão em perfis novos e legados válidos.
- O processo principal deriva POST /reports da origem ws ou wss do servidor de sinalização. Com a configuração padrão, o destino é https://telazero-server.caslu-apps.workers.dev/reports.
- JSON limitado a 180.000 bytes com eventos e amostras recentes. Exclui mídia, títulos, caminhos e mensagens livres. Há checkpoints de 60 s, envio no fim da sessão e intervalo mínimo de 20 s entre disparos críticos. A pendência fica em userData/pending-report.json.
- Resultado histórico de npm.cmd test na Etapa 5A: 29/29 aprovados. Sem empacotamento.

## Etapa 6 — auditoria técnica

- A suíte então existente passou em 29/29. A auditoria encontrou bloqueios fora da cobertura dos testes. Com o PresenceEngine local, o espectador recebia viewerKey e enfileirava ICE na direção errada. A criação da oferta também apagava a fila anterior ao peer. O timer de 350 ms podia fechar uma nova sessão.
- Simulações mostraram falso sucesso do opt-out após falha de escrita e escolha incorreta de PID quando faltava ParentProcessId. A revisão também identificou perda de campos técnicos, sobreposição de envios, risco no fechamento, callbacks obsoletos e funções inexistentes após importação.
- Parecer da época: ajustes necessários. A auditoria não alterou os fontes. A confirmação de áudio da Etapa 2 pertence à versão histórica.

## Etapa 7 — correções e regressões de 17/12/2026

### Conexão, áudio e perfil

- C01–C03 e I10/I11. O cliente decide a direção ICE pelo transmissor assistido, streamId e peer, mantendo o formato de sinalização. A criação inicial da oferta preserva a fila. A troca de visualização cancela o timer de 350 ms. Sessão e peer são verificados antes de retirar um slot. Sondas substituídas são canceladas e eventos antigos do WebSocket são ignorados.
- C04 e I12. A gravação usa temporário no mesmo diretório e substituição atômica. O estado persistido só é confirmado após a gravação. Erros chegam à interface. Se o opt-out falhar, os uploads ficam suspensos nesta execução e é preciso repetir a gravação antes de sair. Um perfil ilegível é preservado com uploads e escrita bloqueados. A importação atualiza a interface e reconecta com o perfil restaurado.
- C05 e I06/I08. Para excluir áudio, a reconsulta Win32_Process precisa confirmar árvore única, nome e PID escolhido. tasklist não autoriza exclusão. PID alterado, ambíguo ou ausente impede iniciar a transmissão. O PCM só é liberado após a confirmação de captura emitida pelo helper. Há tratamento de falha de processo, stderr, exit, atraso na inicialização e rollback via stopLocalBroadcast().

### Relatórios

- I01/I02. A lista de campos técnicos inclui motivo de recuperação, códigos de falha, categoria de erro, codec, limitação de qualidade, freezeCount, motor de captura e estado/modo WASAPI. Textos arbitrários continuam excluídos.
- I03–I05 e I14. Uma fila serializa os envios. O processo principal mantém um checkpoint único para as janelas ativas. O encerramento usa Promise.race com prazo de 1.500 ms e salva o relatório mais recente antes de cancelar operações atrasadas. A pendência é reenviada separadamente do histórico atual. Pendências sem origem conhecida ou de outra origem são descartadas. Desativar cancela a fila e remove o arquivo pendente.

### Evidências e limites

- Primeira execução da Etapa 7: 40/41. O WebSocket simulado não implementava send(). A simulação foi completada e foram adicionados testes de rollback e checkpoint compartilhado.
- Execução final de npm.cmd test: 43/43 aprovados, 0 falhas, 0 cancelados, 0 ignorados, 0 pendentes, 1768,5199 ms, saída 0. O aviso de perfil ilegível é esperado no teste com JSON inválido. O teste de fechamento com fetch que ignora abort passou em 1513,9324 ms.
- A suíte usa o PresenceEngine local, peers simulados, processos simulados, perfis temporários e requisições simuladas. Os fluxos da interface e do agendador foram exercitados com dependências simuladas. A mensagem de prontidão foi conferida no executável nativo local.
- Sem teste ao vivo do Worker Cloudflare, transmissão entre redes, nova medição RMS do Discord ou validação visual do Electron. Sem build nesta etapa. Na Etapa 8, verificar o executável 3.6.0 e o helper em dist/win-unpacked/resources/app.asar.unpacked/native/wasapi-loopback/bin/wasapi-loopback.exe.
- Pontos da auditoria fora do escopo obrigatório desta rodada incluem a seleção preferencial do app de chamada (I07), expiração e identificação completa da geração ICE (I09), resposta genérica do host local para /reports (I13) e distinção entre o rótulo da fonte na sinalização e o conteúdo do relatório (I15).

## Etapa 8 — Build Windows x64 v3.6.0 concluído em 17/12/2026

- Antes do empacotamento, `npm.cmd test` aprovou 43/43 testes em 1772,8602 ms, sem falhas, cancelamentos ou testes ignorados ou pendentes. Saída 0.
- `npm.cmd run dist:win` terminou com saída 0 em 00:02:12.8816371, usando electron-builder 26.18.0 e Electron 45.7.0. Sem alterações nos fontes ou testes. O pacote usa o ícone padrão do Electron e não tem assinatura digital. O campo author está ausente.
- Portátil conferido em disco: `dist/telazero 3.6.0.exe` (110.559.703 bytes).
- Instalador NSIS: `dist/telazero Setup 3.6.0.exe` (121.577.039 bytes).
- Helper: `dist/win-unpacked/resources/app.asar.unpacked/native/wasapi-loopback/bin/wasapi-loopback.exe` (169.984 bytes). SHA-256 idêntico ao original: `1CAF145E8A7A9851FC34B31D7628319B84E0C16A3137861B32239DD7055201DD`.
- Raiz conferida sem AGENTS.md ou .codex/. Build pronto para teste ao vivo da telemetria no Cloudflare e upload manual no Google Drive. Ambos permanecem pendentes.

## Etapa 9 — TelaZero v1.0.0 (17/12/2026)

- Projeto criado por robocopy a partir de telazero-v3.6.0 com exclusão de dist e .git da raiz. Histórico anterior preservado. Pacote telazero, produto TelaZero, appId com.telazero.desktop. Interface, títulos, pop-out e exportações atualizados.
- Mantidos wss://telazero-server.caslu-apps.workers.dev e HTTPS /reports, protocolo de sinalização, canal de dados e formato de backup. Na primeira abertura, o perfil é criado exclusivamente em appData/telazero; nenhuma pasta externa é importada. Perfis nomeados usam pastas separadas dentro de appData.
- A barra mostra “Aguardando espectador...” ao transmitir sem espectadores, mesmo sem amostras. “Aguardando vídeo...” fica reservado ao espectador antes do primeiro frame remoto.
- npm.cmd test aprovou 46/46 em 1814,5383 ms, saída 0. Testes novos com perfis temporários das duas origens e transições da barra simuladas.
- npm.cmd run dist:win terminou em 00:02:03.3656483, saída 0. Electron 45.7.0, electron-builder 26.18.0, Windows x64. Ícone padrão, sem certificado de assinatura e sem campo author.
- Portátil dist/TelaZero 1.0.0.exe (110.626.803 bytes). Instalador dist/TelaZero Setup 1.0.0.exe (121.576.998 bytes).
- dist/win-unpacked/resources/app.asar.unpacked/native/wasapi-loopback/bin/wasapi-loopback.exe (169.984 bytes), SHA-256 idêntico ao original: 1CAF145E8A7A9851FC34B31D7628319B84E0C16A3137861B32239DD7055201DD.
- Sem AGENTS.md ou .codex/ na raiz. A instalação em perfil real, o Worker em produção e a transmissão entre PCs não foram exercitados nesta etapa.

## Etapa 10 — Aviso de diagnóstico na instalação e primeira abertura (17/12/2026)

- O perfil novo ou legado sem decisão inicia com telemetryNoticeSeen=false. O modal central aparece antes do cadastro ou da conexão. As duas opções gravam a decisão e autoTelemetryEnabled juntas por substituição atômica. Uma falha mantém o aviso aberto, exibe o erro e permite nova tentativa. O painel Diagnóstico reflete a escolha.
- O principal aguarda a escolha antes de enviar, inclusive na recuperação de pendências e no fechamento. Desativar limpa a pendência. O aviso é por perfil e não reaparece se a decisão já foi salva, inclusive ao alternar entre instalado e portátil usando o mesmo perfil.
- NSIS assistido com seleção de diretório e nsis.license apontando para build/aviso-instalador.txt (UTF-8 com BOM e CRLF). Texto completo confirmado em UTF-16LE no cabeçalho descompactado do instalador. Os dois botões e o IPC foram encontrados em app.asar. A instalação e a interface não foram executadas visualmente.
- npm.cmd test: 51/51 aprovados em 1765,6946 ms, saída 0. Cinco novos testes cobrem migração, escolhas, pendências, falha de gravação, sincronização do painel e aviso NSIS.
- npm.cmd run dist:win: Windows x64, Electron 45.7.0, electron-builder 26.18.0, saída 0 em 00:02:03.8486734. Ícone padrão, campo author ausente e sem assinatura digital.
- Executáveis finais substituem os da Etapa 9: dist/TelaZero 1.0.0.exe (110.601.219 bytes) e dist/TelaZero Setup 1.0.0.exe (121.584.277 bytes).
- dist/win-unpacked/resources/app.asar.unpacked/native/wasapi-loopback/bin/wasapi-loopback.exe (169.984 bytes), SHA-256 idêntico ao original. Raiz sem AGENTS.md ou .codex/.

## Etapa 11 — TelaZero v1.1.0 (17/12/2026)

- Cópia versionada por robocopy (código 1). Trabalho restrito à nova versão.
- O processo principal consolida até 150 eventos e 600 amostras sob o limite de 180.000 bytes do POST. O SHA-256 inclui ocorrências técnicas com seus horários, erros e estado WASAPI. Ignora sentAt e generatedAt. O recibo telemetry-last.json guarda lastSentHash por origem após sucesso HTTP.
- O rascunho atômico pending-report.json em userData acompanha mudanças, inclusive erros e fim de transmissão, sem POST imediato. Um temporizador de 600.000 ms continua na bandeja. Ao sair, before-quit aguarda até cerca de 1,5 s. Pendências são recuperadas na abertura após decisão do aviso. Opt-out cancela envios e apaga a pendência. Se o servidor processar o POST e a confirmação se perder, pode haver repetição na recuperação.
- Configurações → Minimizar para a bandeja do sistema (segundo plano) → Salvar e Aplicar. Preferência booleana atômica, desligada por padrão. Com ela ativa, minimizar e X ocultam a janela. Clique ou duplo clique restaura. O menu oferece Abrir TelaZero e Sair do TelaZero.
- npm.cmd test aprovou 55/55 em 1810,3127 ms, saída 0. Nenhuma falha, cancelamento, teste ignorado ou pendente. HTTP e bandeja simulados. Sem teste visual, instalação, envio em produção ou captura WASAPI real.
- npm.cmd run dist:win terminou em 00:01:52.9064108, saída 0. Windows x64, Electron 45.7.0, electron-builder 26.18.0. Sem author e certificado, ícone padrão no executável. PNG da bandeja 32×32 incluído por electron/**/* e validado. Na inspeção do app.asar, a leitura dos scripts aninhados exigiu separadores Windows. Os fontes conferidos coincidem byte a byte.
- dist/TelaZero 1.1.0.exe (110.613.201 bytes) e dist/TelaZero Setup 1.1.0.exe (121.586.068 bytes).
- dist/win-unpacked/resources/app.asar.unpacked/native/wasapi-loopback/bin/wasapi-loopback.exe (169.984 bytes), SHA-256 igual ao helper local 1CAF145E8A7A9851FC34B31D7628319B84E0C16A3137861B32239DD7055201DD. Sem arquivos extras de agente.

## Etapa 12 — Correção da barra superior no Compacto (TelaZero v1.1.0)

- Mantidas as larguras de 350 px e mínima de 320 px. O CSS impede encolhimento e quebra de linha, ajusta fontes e espaços e oculta Maximizar apenas no Compacto. O perfil compacto aplica o estilo antes do aviso inicial. HOST ativo aparece como ponto no T, com porta na dica e atalho preservado.
- tests/titlebar.test.js usa o HTML da barra e CSS reais em Electron oculto, sem executar IPC ou conectar o produto. Verificou visibilidade, limites, ausência de sobreposição e margem direita mínima de 4 px. Foram 14 combinações com e sem HOST, Compacto a 320, 349 e 350 px e retorno a Barra Lateral e Studio Pro a 960 e 1280 px. Sem teste manual do aplicativo instalado.
- npm.cmd test terminou com saída 0 em 1828,8141 ms. 56/56 aprovados, zero falhas, cancelados, ignorados ou pendentes.
- npm.cmd run dist:win terminou com saída 0 em 00:01:58.1092207 (Windows x64, Electron 45.7.0, electron-builder 26.18.0). Sem author e certificado, ícone padrão do executável. Versão 1.1.0, HTML, CSS e JS conferidos no app.asar. SHA-256 do helper idêntico ao local. Sem arquivos extras de agente. Estes artefatos substituem os da Etapa 11.
- dist/TelaZero 1.1.0.exe (110633871 bytes).
- dist/TelaZero Setup 1.1.0.exe (121586382 bytes).
- dist/win-unpacked/resources/app.asar.unpacked/native/wasapi-loopback/bin/wasapi-loopback.exe (169984 bytes).

## Etapa 13 — H.264 por padrão e remoção de AV1 (TelaZero v1.1.0)

- Removidos o item AV1 do seletor, a flag MediaFoundationAV1Encoding, a preferência em WebRTC/SDP e os códigos de telemetria associados. Mantidos VP9 opcional e H.264 por padrão, com aceleração quando disponível. Perfis com preferência antiga em audioPrefs.preferredCodec são normalizados para h264 e salvos atomicamente na carga.
- As capacidades e o SDP excluem formatos incompatíveis e os respectivos RTX. As alternativas seguem a ordem do Chromium na ausência de H.264. Uma oferta só com AV1 é recusada. Não se força suporte inexistente.
- Primeira suíte 59/60. O teste I08 executava a função de captura isolada sem normalizeVideoCodec. O teste passou a importar a função real. Incluído também o caso de oferta exclusivamente AV1. npm.cmd test final com 61/61 em 1830,8646 ms, saída 0, sem falhas, cancelamentos, ignorados ou pendências.
- Dois peers WebRTC locais no Electron negociaram H.264 em oferta e resposta, e VP8 sem H.264 no transmissor. Sem envio de mídia, teste entre computadores, medição de FPS ou comprovação de uso de NVENC, AMF ou QSV.
- npm.cmd run dist:win terminou em 00:01:57.1637041, saída 0. Windows x64, Electron 45.7.0 e electron-builder 26.18.0. Sem author e certificado, ícone padrão do executável. Versão 1.1.0 verificada. Os 19 arquivos JS, HTML, CSS e JSON de renderer e electron no app.asar coincidem com os fontes e não contêm AV1. SHA-256 do helper igual ao local. Sem arquivos extras de agente. Os artefatos substituem os da Etapa 12.
- dist/TelaZero 1.1.0.exe (110606266 bytes).
- dist/TelaZero Setup 1.1.0.exe (121586607 bytes).
- dist/win-unpacked/resources/app.asar.unpacked/native/wasapi-loopback/bin/wasapi-loopback.exe (169984 bytes).

## Etapa 14 — TelaZero v1.2.0 para Windows x64

- Cópia da 1.1.0 sem dist, com dependências reaproveitadas. Origem preservada. Versão atualizada nos manifestos, barra superior e diagnóstico.
- O caminho nativo padrão solicitava até 240 Hz e o sender permitia 75 FPS para alvo 60. Isso explica a possibilidade de 74–76 FPS. Sem rastreamento da sessão original, não há prova de que o Worker produziu essa taxa. Agora a captura nativa e o sender usam o alvo. Só o CFR opcional pede sobreamostragem. WebCodecs e Canvas acumulam prazos fracionários e descartam atraso sem rajada de recuperação. Métricas sem truncamento artificial.
- Em 1080p60, inclusive 2560×1080, o perfil Jogo usa 3200/6000/8000 kbps no SDP e até 8.000.000 bps por espectador. Em fontes acima de 2:1, Jogo usa balanced. Híbrido e Texto mantêm resolução. Texto limita a 6,8 Mbps. Mantidos H.264 preferencial e VP9 opcional. A taxa máxima de vídeo não garante teto instantâneo de UDP com áudio, cabeçalhos, retransmissões e quadros-chave.
- PiP no palco compartilhado com os dois elementos existentes, áudio local mudo, troca visual, recolhimento e limpeza ao sair. Inicia recolhido em Compacto ou janela menor que 520 px. Mantida a janela separada do Compacto.
- /reports inclui role, resolution (nula sem dimensão válida) e sessionTag aleatório de seis dígitos hex por sessão do aplicativo. A resolução acompanha a fonte principal. WASAPI aceita apenas booleanos extras, com confirmação do alvo de exclusão ao iniciar. Mudança de dispositivo depende do sinal do helper. Consentimento, bandeja e deduplicação SHA-256 preservados.
- npm.cmd test passou 66/66 em 1842,0054 ms, sem falhas ou testes ignorados. Preservados os 61 casos anteriores com expectativas atualizadas de versão e limites. Simulação de 144 e 200 Hz gerou 600 quadros em 10 s por caso. Electron verificou o PiP e os parâmetros reais do sender após oferta com Canvas 2560×1080. Logs em teste-etapa14.log e build-etapa14.log.
- Limites da validação: sem teste entre PCs, monitor físico de alta taxa, medição de perda ou jitter, comprovação de encoder por hardware, áudio WASAPI real, envio ao servidor ou instalação interativa. O caminho nativo pode entregar menos de 60 FPS dependendo da sincronização do monitor.
- npm.cmd run dist:win terminou com saída 0. Electron 45.7.0 e electron-builder 26.18.0. Ícone padrão, sem author ou certificado de assinatura. Versões PE 1.2.0. Os 20 arquivos de electron e renderer no ASAR coincidem com os fontes e não contêm o codec removido. A leitura usou separadores nativos do Windows. ASAR e helper extraídos dos dois executáveis coincidem byte a byte com win-unpacked. Helper idêntico ao binário local, sem recompilação.
- dist/TelaZero 1.2.0.exe (110608264 bytes). SHA-256 4cbeec2c4fada3adcce6415f1c3ea5d9a0c5175c0700c47e5e15a79cdb3a4658
- dist/TelaZero Setup 1.2.0.exe (121587756 bytes). SHA-256 87b8ff89b656d10726078fddc32fbec1fb104ca1f291bd722a40e2bce4c99284
- dist/win-unpacked/resources/app.asar.unpacked/native/wasapi-loopback/bin/wasapi-loopback.exe (169984 bytes). SHA-256 1caf145e8a7a9851fc34b31d7628319b84e0c16a3137861b32239dd7055201dd

## Etapa 15 — Preparação do repositório público e commit inicial (19/12/2026)

- Preparado `C:\Users\caslu\Documents\telazero` a partir da origem v1.2.0, preservando a origem. A cópia omite `dist/`, `node_modules/`, logs e temporários; mantém fontes C++ e o helper WASAPI compilado exigido pelo empacotamento.
- Adicionados `LICENSE` (texto completo GPL-3.0), `.gitignore` e README pt-BR. Metadados npm: author `veiga-veiga`, licença `GPL-3.0-only`, homepage e repository oficiais; versão 1.2.0 e configuração de build/NSIS mantidas.
- `npm.cmd ci` concluiu. `npm.cmd test`: segunda execução aprovou 66/66, sem falhas. A primeira execução teve 64/66 porque dois testes Electron concorrentes receberam EBUSY no executável; a repetição completa passou sem mudanças nos fontes.
- Instalação reportou 13 vulnerabilidades nas dependências (12 moderadas, 1 alta). Não foi executado `npm audit fix`.
- Repositório Git inicializado em `main`, remote oficial configurado e commit inicial local criado. Nenhum push executado. A auditoria do staging confirmou ausência de segredos/credenciais, perfis, logs, `.env`, `dist/`, `node_modules/` e arquivos extras de agente.
- Limites: suíte automatizada não substitui validação entre PCs, captura WASAPI real ou instalação física; vulnerabilidades relatadas pelo npm permanecem para revisão.

## Etapa 17 — TelaZero 1.3.0 · 19/12/2026

- Electron 45.7.0, electron-builder 26.18.0 e electron-updater 6.8.11. O build local usa --publish never. Provedor GitHub veiga-veiga/telazero confirmado em resources/app-update.yml.
- NSIS consulta ao carregar a janela principal, baixa sob demanda e instala na saída ou ao reiniciar. O portátil consulta releases/latest e só abre releases HTTPS oficiais. Desenvolvimento sem consulta. IPC restrito ao documento principal, notas como texto, feedback manual em Configurações e falhas de consulta automática silenciosas.
- npm.cmd test aprovou 77/77, sem pulos. Os arquivos anteriores passaram isoladamente em 65/65 (histórico indicava 66). Apenas a expectativa de versão mudou. Mais 12 testes simulam atualização e falhas.
- Override de semver 7.8.6 para electron-updater. npm.cmd audit --omit=dev sem achados. Árvore completa com 12 moderados e 1 alto.
- npm.cmd run dist:win concluído para x64 sem assinatura. SHA-512 e tamanho do instalador conferidos com latest.yml. Na publicação manual, usar tag v1.3.0 e conferir os nomes TelaZero-Setup-1.3.0.exe e TelaZero-Setup-1.3.0.exe.blockmap no Release, junto de latest.yml e do portátil. Nenhum push ou publicação nesta etapa.
- WASAPI em app.asar.unpacked idêntico ao binário original. Sem validação de instalação física, atualização real entre releases ou streaming entre PCs.

Artefatos locais em dist, bytes e SHA-256
- TelaZero 1.3.0.exe — 110931895 — 7EEE7E817F5F712559253FFAFA7C4E45BA889E09F5A3FB5D62ADE0FB31190852
- TelaZero Setup 1.3.0.exe — 121916918 — EEAE8D8EFF433E7DEAF3D7255D8C5F84604E770D44B7095ACB2584BEDFC4398D
- TelaZero Setup 1.3.0.exe.blockmap — 128231 — 0BF6612A5CCFF36AEB3C76C373F17C3B7AECF141C658E74534C8AB3DF16B487A
- latest.yml — 345 — 66C87F541E876276BD407AEF6E6966D116C0D60F700866830C702AD1382F9709
- wasapi-loopback.exe — 169984 — 1CAF145E8A7A9851FC34B31D7628319B84E0C16A3137861B32239DD7055201DD

## Etapa 18 — GitHub Actions e preparação de privacidade SignPath (19/12/2026)

- Criados `.github/workflows/build-windows.yml` com execução manual, tags `v*` e pull requests de arquivos relevantes; runner Windows, Node.js 22 com cache npm, permissões `contents: read`, instalação/testes/build e upload dos artefatos. Integração SignPath aguardando aprovação; nenhum segredo ou assinatura configurado.
- Criado `PRIVACY.md` em português e resumo em inglês, descrevendo telemetria diagnóstica opcional, `sessionTag`, exclusões, consentimento, controles, exportação local, servidor e contato.
- README atualizado com Download, Privacidade e referência ao workflow e à desinstalação padrão do Windows.
- YAML validado localmente com `js-yaml`; job e permissão mínima conferidos. Revisão do status não encontrou segredos, `dist/`, `node_modules/`, logs ou arquivos de agente entre os arquivos versionados. Nenhum teste funcional ou build local foi executado.

## Etapa 19 — TelaZero v1.3.1 (19/12/2026)

- Sincronização da main até 1a572fc. Captura WGC por getDisplayMedia e applyConstraints sem redimensionamento pelo preset, com teto de 240 Hz inclusive sem CFR e no fallback nativo. Sender limitado a 15/30/60 FPS e CFR opcional no FPS do preset. Escala calculada pela maior razão entre dimensões da track e do alvo, com mínimo 1, ao configurar cada sender e trocar perfil.
- Tetos Jogo/Texto de 10/8,5 Mbps em 1440p e 12/10 Mbps em 2160p. Em 1080p15 Jogo, 3,8 Mbps. Mínimo e início do SDP ajustados.
- WASAPI include/exclude consulta a raiz verificada pelo nome a cada início e repete uma vez em invalid_pid. Se persistir, mantém vídeo e configuração do microfone, desativa áudio do sistema e avisa na interface e no diagnóstico. Árvore ambígua continua bloqueada.
- Node v24.22.3, node --test --test-concurrency=1 tests/*.test.js tests/*.test.mjs, 82/82 passaram. npm.cmd run dist:win concluído em Windows x64, sem assinatura. latest.yml 1.3.1 com path TelaZero-Setup-1.3.1.exe, tamanho e SHA-512 conferidos. Sem push ou tag.
- Testes simulados. Falta medir FPS, carga, jitter, perdas e Hot-Swap em PCs reais, validar áudio físico e executar os pacotes. Captura nativa pode aumentar o consumo de GPU e memória.

Artefatos em dist/ — bytes e SHA-256

- TelaZero Setup 1.3.1.exe — 121917157 — eb25545cfc405749ffca10932ea724b1f90c1edcb367970986b286768626a5cc
- TelaZero Setup 1.3.1.exe.blockmap — 128151 — e230dcd551852a176380f6c702ba4a6acb9a8d20fd6f2352110cc6360ad86c4f
- latest.yml — 345 — 27e44b940725412746cd2b114ec9ecf67555a7a7fd4bedc47b88a1983b80b1e6
- TelaZero 1.3.1.exe — 110936686 — f807a23f63afa17b52d150cb0b3d0c9b4ac5aef734ecfb752b352349b0647737
- win-unpacked/resources/app.asar.unpacked/native/wasapi-loopback/bin/wasapi-loopback.exe — 169984 — 1caf145e8a7a9851fc34b31d7628319b84e0c16a3137861b32239dd7055201dd


## Etapa 21 — TelaZero v1.3.2
- **Heartbeat WebSocket:** intervalo reduzido de 25s para 15s em `renderer/js/signalingClient.js` (janela principal e popout) para manter `lastSeen` atualizado abaixo do timeout de 45s do servidor.
- **Proteção anti-tela-preta (viewer):** timeout de 10s após `WATCH_STARTED` em `renderer/js/webrtcManager.js` com 1 tentativa automática de reenvio de `watch_request`; persistindo sem resposta, encerra a visualização e emite `watch-ended` (`BROADCASTER_TIMEOUT`) com mensagem clara ao usuário.
- **Alívio de CPU_THROTTLE em 4K:** teto de captura WGC reduzido de 240 Hz para `Math.min(120, Math.max(60, safe * 2))` (máximo 120 Hz, `ideal: 120` para 60 FPS) em `renderer/js/sdpUtils.js`.
- **Versão dinâmica:** removidas strings fixas `1.3.0` em `renderer/index.html` e `renderer/js/diagnostics.js`; valores populados via `getAppMeta().appVersion`.
- **Auto-update periódico:** adicionados `startPeriodicChecks(30 * 60 * 1000)` e `stopPeriodicChecks()` em `electron/updater.js` (iniciado em `electron/main.js`) sem interromper nem sobrepor transmissões/visualizações ativas (`autoDownload = false`).
- **Bump e testes:** `package.json` e `package-lock.json` atualizados para `1.3.2`; adicionada suíte `tests/v132.test.mjs` e atualizadas asserções em `tests/captureFlags.test.js`, `tests/sdpUtils.test.mjs` e `tests/stage19.test.mjs`.


## Etapa 22 — Recuperacao limpa de ICE_FAILED, timeout Hot-Swap 12s e limpeza ICE (TelaZero v1.3.3) — 27/12/2026

- **`renderer/js/webrtcManager.js`**:
  - Timeout de primeiro frame do Hot-Swap Make-Before-Break aumentado de `6000ms` para `12000ms` (`hotSwapFrameTimeoutMs = 12000`).
  - Adicionado `_startCleanIceReconnect` e `_clearIceFailedTimers`: em `ICE_FAILED` ou `connectionState === 'failed'`, fecha e descarta imediatamente a `RTCPeerConnection` morta e sua fila `pendingInboundIce`, sem Make-Before-Break paralelo. Faz reconexao limpa (`watch_request`) com timeout de `15000ms` e ate 2 retentativas automaticas (backoff de `2000ms` e `4000ms`). Se esgotar, encerra o estado de assistindo de forma limpa (`watch-ended` com `reason: 'ICE_FAILED'`) e exibe aviso ao usuario.
  - Em `_handleIncomingOffer`, ao substituir uma `RTCPeerConnection` ja existente no mesmo `slot`, esvazia `pendingInboundIce.delete(slot)` antes de recriar a PC (preservando candidatos recebidos antes da primeira offer).
  - Adicionado `iceCandidatePoolSize: 4` em todas as chamadas `new RTCPeerConnection` com STUN Google + Cloudflare.
- **`package.json` e `package-lock.json`**: versao atualizada para `1.3.3`.
- **`tests/v133.test.mjs`**: novos testes cobrindo timeout >= 12000ms, `iceCandidatePoolSize: 4`, recuperacao limpa em `ICE_FAILED` ate esgotar retentativas e descarte de `pendingIceCandidates` antigos ao recriar conexao.
- **Testes**: `node --test --test-concurrency=1 tests/v133.test.mjs tests/v132.test.mjs tests/webrtcIceAndHotSwap.test.mjs` — 13/13 passando.
- **Build Windows x64**: `npm.cmd run dist:win` concluido com sucesso; pasta pronta em `dist/release-1.3.3/` (`TelaZero-Setup-1.3.3.exe`, `TelaZero-Setup-1.3.3.exe.blockmap`, `TelaZero-1.3.3.exe`, `latest.yml`).
