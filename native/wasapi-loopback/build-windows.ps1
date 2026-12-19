$ErrorActionPreference = "Stop"

$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$BinDir = Join-Path $ScriptDir "bin"
$SourceFile = Join-Path $ScriptDir "wasapi-loopback.cpp"
$OutExe = Join-Path $BinDir "wasapi-loopback.exe"

New-Item -ItemType Directory -Force -Path $BinDir | Out-Null

# 1. Tenta localizar Visual Studio Build Tools / MSVC (cl.exe) via vswhere
$vswhere = "${env:ProgramFiles(x86)}\Microsoft Visual Studio\Installer\vswhere.exe"
$vcvars = $null

if (Test-Path $vswhere) {
    $installPath = & $vswhere -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath
    if ($installPath) {
        $candidate = Join-Path $installPath "VC\Auxiliary\Build\vcvars64.bat"
        if (Test-Path $candidate) {
            $vcvars = $candidate
        }
    }
}

if ($vcvars) {
    Write-Host "[telazero] Compilando wasapi-loopback.exe via MSVC..."
    $cmd = "`"$vcvars`" && cl /nologo /O2 /EHsc /std:c++17 `"$SourceFile`" /Fe:`"$OutExe`" ole32.lib mmdevapi.lib"
    cmd /c $cmd
    if ($LASTEXITCODE -eq 0 -and (Test-Path $OutExe)) {
        Write-Host "[telazero] Sucesso! Helper compilado em: $OutExe"
        exit 0
    }
}

Write-Warning "[telazero] MSVC (Visual Studio C++ Build Tools com Windows 10/11 SDK) nao encontrado automaticamente."
Write-Host "Para ativar a exclusao nativa de audio do Discord via WASAPI:"
Write-Host "1. Instale 'Desktop development with C++' (ou Visual Studio Build Tools + Windows 11 SDK)."
Write-Host "2. Execute novamente: npm run build:audio-helper"
Write-Host "Alternativa imediata sem compilar C++: use 'Cabo Virtual (VB-Cable / VoiceMeeter)' na interface do telazero."
exit 1
