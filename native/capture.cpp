#define NOMINMAX
#include <windows.h>
#include <audioclient.h>
#include <audioclientactivationparams.h>
#include <mmdeviceapi.h>
#include <wrl.h>
#include <mmsystem.h>
#include <cstdio>
#include <vector>
#include <deque>
#include <algorithm>
#include <stdexcept>
#include <cstdint>
#include <cmath>
using Microsoft::WRL::ComPtr;
using namespace Microsoft::WRL;
static void check(HRESULT h) { if (FAILED(h)) throw h; }
struct Activation final : RuntimeClass<RuntimeClassFlags<ClassicCom>, IActivateAudioInterfaceCompletionHandler, FtmBase> {
    HANDLE ready = CreateEventW(nullptr, TRUE, FALSE, nullptr);
    HRESULT result = E_PENDING;
    ComPtr<IAudioClient> audio;
    ~Activation() { CloseHandle(ready); }
    STDMETHOD(ActivateCompleted)(IActivateAudioInterfaceAsyncOperation* op) override {
        ComPtr<IUnknown> obj;
        HRESULT hr = op->GetActivateResult(&result, &obj);
        if (FAILED(hr)) result = hr;
        else if (SUCCEEDED(result)) result = obj.As(&audio);
        SetEvent(ready);
        return S_OK;
    }
};
ComPtr<IAudioClient> processAudio(DWORD pid) {
    AUDIOCLIENT_ACTIVATION_PARAMS params{};
    params.ActivationType = AUDIOCLIENT_ACTIVATION_TYPE_PROCESS_LOOPBACK;
    params.ProcessLoopbackParams.TargetProcessId = pid;
    params.ProcessLoopbackParams.ProcessLoopbackMode = PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE;
    PROPVARIANT prop{};
    prop.vt = VT_BLOB;
    prop.blob = {sizeof(params), reinterpret_cast<BYTE*>(&params)};
    auto cb = Make<Activation>();
    ComPtr<IActivateAudioInterfaceAsyncOperation> op;
    check(ActivateAudioInterfaceAsync(VIRTUAL_AUDIO_DEVICE_PROCESS_LOOPBACK, __uuidof(IAudioClient), &prop, cb.Get(), &op));
    if (WaitForSingleObject(cb->ready, 5000) != WAIT_OBJECT_0) throw HRESULT_FROM_WIN32(ERROR_TIMEOUT);
    check(cb->result);
    return cb->audio;
}
ComPtr<IAudioClient> microphone() {
    ComPtr<IMMDeviceEnumerator> devices;
    ComPtr<IMMDevice> device;
    ComPtr<IAudioClient> audio;
    check(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&devices)));
    check(devices->GetDefaultAudioEndpoint(eCapture, eCommunications, &device));
    check(device->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, reinterpret_cast<void**>(audio.GetAddressOf())));
    return audio;
}
constexpr int rate = 44100;
struct Input {
    ComPtr<IAudioClient> audio;
    ComPtr<IAudioCaptureClient> reader;
    // Index packets by WASAPI QPC time, so silence in one stream never shifts the other.
    void open(ComPtr<IAudioClient> client, bool mic) {
        audio = client;
        WAVEFORMATEX fmt{WAVE_FORMAT_PCM,2,rate,rate*4,4,16,0};
        DWORD flags = mic ? AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY : AUDCLNT_STREAMFLAGS_LOOPBACK;
        check(audio->Initialize(AUDCLNT_SHAREMODE_SHARED, flags, 400000, 0, &fmt, nullptr));
        check(audio->GetService(IID_PPV_ARGS(&reader)));
    }
    void collect(int64_t origin, int64_t written, std::deque<int>& mix) {
        UINT32 size;
        while (true) {
            check(reader->GetNextPacketSize(&size));
            if (!size) break;
            BYTE* buf; DWORD flags; UINT64 pos, qpc;
            check(reader->GetBuffer(&buf, &size, &flags, &pos, &qpc));
            auto offset = (static_cast<int64_t>(qpc)-origin)*rate/10000000-written;
            if (!(flags & AUDCLNT_BUFFERFLAGS_SILENT) && offset > -rate && offset < rate*2) {
                auto pcm = reinterpret_cast<int16_t*>(buf);
                for (UINT32 i=0; i<size; ++i) {
                    auto at = offset+i;
                    if (at<0) continue;
                    if (mix.size() <= static_cast<size_t>(at)) mix.resize(static_cast<size_t>(at)+1);
                    mix[at] += (int(pcm[2*i])+pcm[2*i+1])/2;
                }
            }
            check(reader->ReleaseBuffer(size));
        }
    }
};
static int64_t clock100ns() {
    LARGE_INTEGER t,f; QueryPerformanceCounter(&t); QueryPerformanceFrequency(&f);
    return (t.QuadPart/f.QuadPart)*10000000+(t.QuadPart%f.QuadPart)*10000000/f.QuadPart;
}
static void header(FILE* out, uint32_t frames) {
    uint32_t bytes=frames*2, riff=bytes+36, fmt=16, hz=rate, speed=rate*2;
    uint16_t one=1, align=2, bits=16;
    fseek(out,0,SEEK_SET);
    fwrite("RIFF",1,4,out); fwrite(&riff,4,1,out); fwrite("WAVEfmt ",1,8,out);
    fwrite(&fmt,4,1,out); fwrite(&one,2,1,out); fwrite(&one,2,1,out);
    fwrite(&hz,4,1,out); fwrite(&speed,4,1,out); fwrite(&align,2,1,out);
    fwrite(&bits,2,1,out); fwrite("data",1,4,out); fwrite(&bytes,4,1,out);
    fseek(out,0,SEEK_END);
}
int wmain(int argc,wchar_t** argv) {
    if(argc==3 && !wcscmp(argv[1],L"demo")) {
        Sleep(2200);
        return PlaySoundW(argv[2], nullptr, SND_FILENAME|SND_SYNC|SND_NODEFAULT) ? 0 : 1;
    }
    if(argc!=4) return 2;
    FILE* out=nullptr; int64_t written=0; int rc=0;
    try {
        check(CoInitializeEx(nullptr,COINIT_MULTITHREADED));
        DWORD pid=wcstoul(argv[1],nullptr,10);
        HANDLE target=OpenProcess(SYNCHRONIZE,FALSE,pid);
        if (!target) throw HRESULT_FROM_WIN32(GetLastError());
        Input playback,mic;
        playback.open(processAudio(pid),false);
        bool useMic=!wcscmp(argv[2],L"mic");
        if(useMic) mic.open(microphone(),true);
        if(_wfopen_s(&out,argv[3],L"wb") || !out) throw E_ACCESSDENIED;
        header(out,0);
        auto start=clock100ns();
        check(playback.audio->Start());
        if(useMic) check(mic.audio->Start());
        puts("READY"); fflush(stdout);
        std::deque<int> mix;
        for(;;) {
            DWORD pending=0;
            bool stopping=WaitForSingleObject(target,0)==WAIT_OBJECT_0 ||
                !PeekNamedPipe(GetStdHandle(STD_INPUT_HANDLE),nullptr,0,nullptr,&pending,nullptr) || pending ||
                clock100ns()-start>2LL*60*60*10000000;
            playback.collect(start,written,mix);
            if(useMic) mic.collect(start,written,mix);
            auto until=(clock100ns()-start)*rate/10000000-(stopping?0:rate/8);
            std::vector<int16_t> pcm;
            while (written<until) {
                int sample=0;
                if(!mix.empty()) {sample=mix.front(); mix.pop_front();}
                pcm.push_back(static_cast<int16_t>(std::clamp(sample,-32768,32767))); ++written;
            }
            if(!pcm.empty() && fwrite(pcm.data(),2,pcm.size(),out)!=pcm.size()) throw STG_E_WRITEFAULT;
            if(stopping) break;
            Sleep(10);
        }
        playback.audio->Stop(); if(useMic) mic.audio->Stop();
        CloseHandle(target);
    } catch(HRESULT hr) { fprintf(stderr,"WASAPI 0x%08lx\n",hr); rc=1; }
    if(out) { header(out,static_cast<uint32_t>(written)); if(fclose(out)) rc=1; }
    return rc;
}
