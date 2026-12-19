/**
 * telazero WASAPI Process Loopback Helper (Windows 10 build 20348+ / Windows 11)
 *
 * Captura áudio do sistema excluindo um aplicativo de call (ex: Discord.exe)
 * OU isolando somente o áudio de um aplicativo/jogo específico, usando a API oficial
 * Windows WASAPI Process Loopback (AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK).
 *
 * Saída (stdout em modo binário): PCM Float32 intercalado (L, R), 48000 Hz, 2 canais.
 *
 * Uso:
 *   wasapi-loopback.exe --exclude-pid <PID>   (captura todo o PC exceto a árvore do PID)
 *   wasapi-loopback.exe --include-pid <PID>   (captura apenas a árvore do PID)
 */

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <mmdeviceapi.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <wrl/implements.h>
#include <combaseapi.h>
#include <io.h>
#include <fcntl.h>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <atomic>
#include <vector>

#pragma comment(lib, "ole32.lib")
#pragma comment(lib, "mmdevapi.lib")

using namespace Microsoft::WRL;

static std::atomic<bool> g_running{ true };

BOOL WINAPI ConsoleCtrlHandler(DWORD ctrlType) {
    if (ctrlType == CTRL_C_EVENT || ctrlType == CTRL_CLOSE_EVENT || ctrlType == CTRL_BREAK_EVENT) {
        g_running.store(false);
        return TRUE;
    }
    return FALSE;
}

class ActivationHandler : public RuntimeClass<RuntimeClassFlags<ClassicCom>, FtmBase, IActivateAudioInterfaceCompletionHandler> {
public:
    HANDLE eventHandle = nullptr;
    HRESULT activateResult = E_FAIL;
    IAudioClient* audioClient = nullptr;

    ActivationHandler() {
        eventHandle = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    }

    ~ActivationHandler() {
        if (audioClient) audioClient->Release();
        if (eventHandle) CloseHandle(eventHandle);
    }

    STDMETHOD(ActivateCompleted)(IActivateAudioInterfaceAsyncOperation* operation) override {
        HRESULT hrStatus = E_FAIL;
        IUnknown* unk = nullptr;
        HRESULT hr = operation->GetActivateResult(&hrStatus, &unk);
        if (SUCCEEDED(hr) && SUCCEEDED(hrStatus) && unk) {
            activateResult = unk->QueryInterface(__uuidof(IAudioClient), reinterpret_cast<void**>(&audioClient));
            unk->Release();
        } else {
            activateResult = FAILED(hr) ? hr : hrStatus;
        }
        SetEvent(eventHandle);
        return S_OK;
    }
};

int main(int argc, char** argv) {
    if (argc < 3) {
        fprintf(stderr, "Uso: wasapi-loopback.exe [--exclude-pid | --include-pid] <PID>\n");
        return 1;
    }

    bool includeMode = false;
    if (strcmp(argv[1], "--include-pid") == 0) {
        includeMode = true;
    } else if (strcmp(argv[1], "--exclude-pid") == 0) {
        includeMode = false;
    } else {
        fprintf(stderr, "Flag desconhecida: %s\n", argv[1]);
        return 1;
    }

    DWORD targetPid = static_cast<DWORD>(strtoul(argv[2], nullptr, 10));
    if (targetPid == 0) {
        fprintf(stderr, "PID invalido.\n");
        return 1;
    }

    _setmode(_fileno(stdout), _O_BINARY);
    SetConsoleCtrlHandler(ConsoleCtrlHandler, TRUE);

    HRESULT hr = CoInitializeEx(nullptr, COINIT_MULTITHREADED);
    if (FAILED(hr)) {
        fprintf(stderr, "CoInitializeEx falhou: 0x%08lx\n", hr);
        return 2;
    }

    AUDIOCLIENT_ACTIVATION_PARAMS activationParams = {};
    activationParams.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    activationParams.ProcessLoopbackParams.ProcessLoopbackMode = includeMode
        ? PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE
        : PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE;
    activationParams.ProcessLoopbackParams.TargetProcessId = targetPid;

    PROPVARIANT activateParamsProp = {};
    activateParamsProp.vt = VT_BLOB;
    activateParamsProp.blob.cbSize = sizeof(activationParams);
    activateParamsProp.blob.pBlobData = reinterpret_cast<BYTE*>(&activationParams);

    ComPtr<ActivationHandler> handler = Make<ActivationHandler>();
    IActivateAudioInterfaceAsyncOperation* asyncOp = nullptr;

    hr = ActivateAudioInterfaceAsync(
        VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK,
        __uuidof(IAudioClient),
        &activateParamsProp,
        handler.Get(),
        &asyncOp
    );

    if (FAILED(hr)) {
        fprintf(stderr, "ActivateAudioInterfaceAsync falhou: 0x%08lx (requer Windows 10 20348+ / Windows 11)\n", hr);
        CoUninitialize();
        return 3;
    }

    WaitForSingleObject(handler->eventHandle, 5000);
    if (asyncOp) asyncOp->Release();

    if (FAILED(handler->activateResult) || !handler->audioClient) {
        fprintf(stderr, "Ativacao WASAPI falhou: 0x%08lx\n", handler->activateResult);
        CoUninitialize();
        return 4;
    }

    IAudioClient* client = handler->audioClient;

    // Configura formato de saida fixo: 48 kHz, 2 canais, Float32 IEEE (encaixa direto no AudioWorklet)
    WAVEFORMATEXTENSIBLE fmt = {};
    fmt.Format.wFormatTag = WAVE_FORMAT_EXTENSIBLE;
    fmt.Format.nChannels = 2;
    fmt.Format.nSamplesPerSec = 48000;
    fmt.Format.wBitsPerSample = 32;
    fmt.Format.nBlockAlign = (fmt.Format.nChannels * fmt.Format.wBitsPerSample) / 8;
    fmt.Format.nAvgBytesPerSec = fmt.Format.nSamplesPerSec * fmt.Format.nBlockAlign;
    fmt.Format.cbSize = sizeof(WAVEFORMATEXTENSIBLE) - sizeof(WAVEFORMATEX);
    fmt.Samples.wValidBitsPerSample = 32;
    fmt.dwChannelMask = SPEAKER_FRONT_LEFT | SPEAKER_FRONT_RIGHT;
    fmt.SubFormat = KSDATAFORMAT_SUBTYPE_IEEE_FLOAT;

    DWORD streamFlags = AUDCLNT_STREAMFLAGS_LOOPBACK |
                        AUDCLNT_STREAMFLAGS_EVENTCALLBACK |
                        AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM |
                        AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;

    hr = client->Initialize(
        AUDCLNT_SHAREMODE_SHARED,
        streamFlags,
        200000, // 20ms buffer (unidades de 100ns)
        0,
        reinterpret_cast<WAVEFORMATEX*>(&fmt),
        nullptr
    );

    if (FAILED(hr)) {
        fprintf(stderr, "IAudioClient::Initialize falhou: 0x%08lx\n", hr);
        CoUninitialize();
        return 5;
    }

    HANDLE sampleReadyEvent = CreateEventW(nullptr, FALSE, FALSE, nullptr);
    client->SetEventHandle(sampleReadyEvent);

    IAudioCaptureClient* captureClient = nullptr;
    hr = client->GetService(__uuidof(IAudioCaptureClient), reinterpret_cast<void**>(&captureClient));
    if (FAILED(hr) || !captureClient) {
        fprintf(stderr, "GetService(IAudioCaptureClient) falhou: 0x%08lx\n", hr);
        CloseHandle(sampleReadyEvent);
        CoUninitialize();
        return 6;
    }

    hr = client->Start();
    if (FAILED(hr)) {
        fprintf(stderr, "IAudioClient::Start falhou: 0x%08lx\n", hr);
        captureClient->Release();
        CloseHandle(sampleReadyEvent);
        CoUninitialize();
        return 7;
    }

    fprintf(stderr, "[wasapi-loopback] Capturando (%s PID %lu) em 48kHz stereo Float32...\n",
            includeMode ? "include" : "exclude", targetPid);
    fflush(stderr);

    std::vector<float> silenceBuf;
    while (g_running.load()) {
        DWORD waitRes = WaitForSingleObject(sampleReadyEvent, 100);
        if (waitRes != WAIT_OBJECT_0 && waitRes != WAIT_TIMEOUT) break;

        UINT32 packetLength = 0;
        while (SUCCEEDED(captureClient->GetNextPacketSize(&packetLength)) && packetLength > 0) {
            BYTE* data = nullptr;
            UINT32 numFrames = 0;
            DWORD flags = 0;

            hr = captureClient->GetBuffer(&data, &numFrames, &flags, nullptr, nullptr);
            if (FAILED(hr)) break;

            const size_t sampleCount = static_cast<size_t>(numFrames) * 2;
            const size_t byteCount = sampleCount * sizeof(float);

            if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
                if (silenceBuf.size() < sampleCount) silenceBuf.assign(sampleCount, 0.0f);
                if (fwrite(silenceBuf.data(), 1, byteCount, stdout) != byteCount) {
                    g_running.store(false);
                }
            } else if (data && byteCount > 0) {
                if (fwrite(data, 1, byteCount, stdout) != byteCount) {
                    g_running.store(false);
                }
            }

            captureClient->ReleaseBuffer(numFrames);
            fflush(stdout);
        }
    }

    client->Stop();
    captureClient->Release();
    CloseHandle(sampleReadyEvent);
    CoUninitialize();
    return 0;
}
