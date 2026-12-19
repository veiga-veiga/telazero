# Privacidade do TelaZero

## Português

### Relatórios de diagnóstico opcionais

Com a opção ativada, o TelaZero envia relatórios técnicos para ajudar a diagnosticar problemas de conexão e desempenho. Eles podem conter métricas de WebRTC (como estado da conexão, latência e perda de pacotes), FPS, resolução, codec, contadores e eventos técnicos de erro, além do resultado e estado do WASAPI. O relatório usa um `sessionTag` aleatório de seis caracteres hexadecimais para agrupar dados de uma sessão; ele não é o nome nem um identificador da conta do usuário. Os dados enviados são filtrados para campos técnicos permitidos.

Os relatórios não incluem nome de usuário, endereço IP gravado no relatório, conteúdo de tela ou áudio, nomes de janelas, processos ou dispositivos, nem lista de amigos. O vídeo e o áudio da chamada são transmitidos entre participantes pela conexão WebRTC e não fazem parte dos relatórios de diagnóstico.

### Consentimento e controles

Na primeira abertura, antes de usar o aplicativo, o TelaZero apresenta um aviso e permite escolher se os relatórios automáticos serão ativados. O instalador NSIS também exibe um aviso informativo; continuar a instalação não significa consentimento. A escolha pode ser alterada a qualquer momento no painel Diagnóstico das Configurações. Ao desligar os relatórios, os envios automáticos são suspensos e a fila local pendente é removida.

O perfil e os dados de diagnóstico são mantidos localmente nos dados de usuário do aplicativo. O usuário pode exportar o relatório de diagnóstico localmente pela interface e excluir os dados locais ao remover os dados do aplicativo ou o perfil correspondente. Desinstalar o TelaZero segue o fluxo padrão do Windows; a remoção de dados de perfil pode depender da limpeza dos dados de usuário.

### Servidor e contato

A sinalização e os relatórios usam `telazero-server.caslu-apps.workers.dev` (relatórios pelo endpoint HTTPS `/reports`). Para dúvidas ou solicitações, abra uma [GitHub Issue](https://github.com/veiga-veiga/telazero/issues).

## English summary

Optional diagnostic reports contain filtered technical WebRTC, FPS, resolution, codec, and WASAPI status metrics, plus a random six-character hexadecimal `sessionTag` for session grouping. They do not contain a username, an IP address stored in the report, screen or audio content, window/process/device names, or a friends list. The app asks for a choice on first launch; the NSIS installer displays an informational notice, and automatic reporting can be turned off in Settings. Users can export reports locally and remove local profile data. Signaling and reports use `telazero-server.caslu-apps.workers.dev`. Contact: [GitHub Issues](https://github.com/veiga-veiga/telazero/issues).
