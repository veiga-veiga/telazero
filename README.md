# TelaZero

O TelaZero é um aplicativo para Windows de compartilhamento de tela P2P. Ele oferece vídeo H.264 com aceleração por GPU quando disponível, captura seletiva de áudio via WASAPI para compartilhar o áudio de um aplicativo sem incluir o eco do Discord, PiP simultâneo, Modo Compacto e System Tray opcional. O envio de telemetria de diagnóstico pode ser desativado nas configurações.

## Requisitos

- Windows 10 ou superior.
- Node.js e npm.
- Para compilar o helper nativo WASAPI: Visual Studio C++ Build Tools e Windows SDK.

## Desenvolvimento

No PowerShell, na pasta do projeto:

```powershell
npm.cmd install
npm.cmd test
npm.cmd start
npm.cmd run dist:win
```

O instalador NSIS e a versão portátil são gerados em `dist/`. O helper WASAPI incluído é `native/wasapi-loopback/bin/wasapi-loopback.exe`; para recompilá-lo, use `npm.cmd run build:audio-helper`.

## Licença

Este projeto está licenciado sob a GNU General Public License versão 3.0, somente (`GPL-3.0-only`). Consulte o arquivo [LICENSE](LICENSE) para o texto completo.
