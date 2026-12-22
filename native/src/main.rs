use std::{collections::VecDeque, error::Error, ffi::c_void, fs::OpenOptions, io::{self, BufRead, BufWriter, Write}, os::windows::ffi::OsStrExt, sync::mpsc, thread, time::Duration};
use wasapi::{initialize_mta, AudioCaptureClient, AudioClient, DeviceEnumerator, Direction, Role, SampleType, StreamMode, WaveFormat};

type Result<T> = std::result::Result<T, Box<dyn Error>>;
const RATE: i64 = 44100;
#[link(name="kernel32")]
extern "system" {
    fn OpenProcess(access:u32, inherit:i32, pid:u32)->*mut c_void;
    fn WaitForSingleObject(handle:*mut c_void, ms:u32)->u32;
    fn CloseHandle(handle:*mut c_void)->i32;
    fn QueryPerformanceCounter(value:*mut i64)->i32;
    fn QueryPerformanceFrequency(value:*mut i64)->i32;
}
#[link(name="winmm")]
extern "system" { fn PlaySoundW(file:*const u16, module:usize, flags:u32)->i32; }
fn clock(freq:i64)->i64 {
    let mut now=0;
    unsafe { QueryPerformanceCounter(&mut now); }
    (now/freq)*10_000_000+(now%freq)*10_000_000/freq
}
struct Input { audio: AudioClient, reader:AudioCaptureClient, buf:Vec<u8>, peak:i32 }
impl Input {
    fn open(mut audio:AudioClient, convert:bool)->Result<Self> {
        let fmt=WaveFormat::new(16,16,&SampleType::Int,RATE as usize,2,None);
        audio.initialize_client(&fmt,&Direction::Capture,&StreamMode::PollingShared{autoconvert:convert,buffer_duration_hns:400_000})?;
        let reader=audio.get_audiocaptureclient()?;
        Ok(Self{audio,reader,buf:vec![],peak:0})
    }
    fn collect(&mut self,origin:i64,written:i64,mix:&mut VecDeque<i32>)->Result<()> {
        while let Some(n)=self.reader.get_next_packet_size()? {
            if n==0 {break}
            if n>RATE as u32 {return Err("invalid packet size".into())}
            self.buf.resize(n as usize*4,0);
            let (frames,info)=self.reader.read_from_device(&mut self.buf)?;
            if info.flags.silent {continue}
            let offset=(info.timestamp as i64-origin)*RATE/10_000_000-written;
            if !(-RATE..RATE*2).contains(&offset) {continue}
            for (i,p) in self.buf[..frames as usize*4].chunks_exact(4).enumerate(){
                let at=offset+i as i64;
                if at<0 {continue}
                let sample=(i16::from_le_bytes([p[0],p[1]]) as i32+i16::from_le_bytes([p[2],p[3]]) as i32)/2;
                self.peak=self.peak.max(sample.abs());
                let at=at as usize;
                if at>=mix.len(){mix.resize(at+1,0)}
                mix[at]+=sample;
            }
        }
        Ok(())
    }
}
fn run()->Result<()> {
    let args:Vec<_>=std::env::args_os().skip(1).collect();
    if args.len()==2 && args[0]=="demo" {
        let file:Vec<_>=args[1].encode_wide().chain(Some(0)).collect();
        // The parent releases playback only after capture is ready.
        let mut go=String::new();
        if io::stdin().read_line(&mut go)?==0 || go.trim()!="play" {return Err("cancelled".into())}
        if unsafe{PlaySoundW(file.as_ptr(),0,0x20002)}==0 {return Err("sample playback failed".into())}
        return Ok(())
    }
    if args.len()!=3 {return Err("expected PID mic|no-mic|mic-no-computer|no-computer OUTPUT.wav".into())}
    let pid=args[0].to_string_lossy().parse::<u32>()?;
    let handle=unsafe{OpenProcess(0x100000,0,pid)};
    if handle.is_null(){return Err(io::Error::last_os_error().into())}
    initialize_mta().ok()?;
    let mode=args[1].to_string_lossy();
    let computer=mode=="mic" || mode=="no-mic" || mode.starts_with("fixture:");
    let mic_enabled=mode=="mic" || mode=="mic-no-computer" || mode.starts_with("fixture:");
    // Ask WASAPI to convert the process loopback stream to the fixed WAV format.
    // Meeting clients and output devices commonly expose 48 kHz or more than
    // two channels, which otherwise produces an unusable capture on some PCs.
    let mut playback=if computer {Some(Input::open(AudioClient::new_application_loopback_client(pid,true)?,true)?)} else {None};
    let mut mic=if mode=="mic" {
        let dev=DeviceEnumerator::new()?.get_default_device_for_role(&Direction::Capture,&Role::Communications).map_err(|e|format!("microphone: {e}"))?;
        Some(Input::open(dev.get_iaudioclient()?,true).map_err(|e|format!("microphone: {e}"))?)
    }else if mode=="mic-no-computer" {
        let dev=DeviceEnumerator::new()?.get_default_device_for_role(&Direction::Capture,&Role::Communications).map_err(|e|format!("microphone: {e}"))?;
        Some(Input::open(dev.get_iaudioclient()?,true).map_err(|e|format!("microphone: {e}"))?)
    }else if let Some(peer)=mode.strip_prefix("fixture:"){
        Some(Input::open(AudioClient::new_application_loopback_client(peer.parse()?,true)?,false)?)
    }else if !mic_enabled {None}else{return Err("invalid mic option".into())};
    let file=OpenOptions::new().write(true).create_new(true).open(&args[2])?;
    let spec=hound::WavSpec{channels:1,sample_rate:RATE as u32,bits_per_sample:16,sample_format:hound::SampleFormat::Int};
    let mut wav=hound::WavWriter::new(BufWriter::new(file),spec)?;
    let (tx,rx)=mpsc::channel();
    thread::spawn(move||{for line in io::stdin().lock().lines().map_while(|s|s.ok()){if tx.send(line).is_err(){return}}let _=tx.send("stop".into());});
    let mut freq=0;
    unsafe{QueryPerformanceFrequency(&mut freq);}
    let origin=clock(freq);
    if let Some(p)=&mut playback {p.audio.start_stream()?}
    if let Some(m)=&mic {m.audio.start_stream()?}
    println!("WAV 1ch {}Hz 16bit",RATE); println!("READY"); io::stdout().flush()?;
    let (mut written,mut last)=(0,0);
    let mut mix=VecDeque::new();
    let mut paused=false;
    loop {
        let now=clock(freq);
        let cmd=rx.try_recv().ok();
        let stopped=cmd.as_deref()==Some("stop") || unsafe{WaitForSingleObject(handle,0)}!=258 || now-origin>=72_000_000_000;
        if cmd.as_deref()==Some("pause") && !paused {
            if let Some(p)=&mut playback {p.audio.stop_stream()?}if let Some(m)=&mic {m.audio.stop_stream()?}
            mix.clear();paused=true;
        }
        if cmd.as_deref()==Some("resume") && paused {
            if let Some(p)=&mut playback {p.audio.reset_stream()?;p.audio.start_stream()?}
            if let Some(m)=&mic {m.audio.reset_stream()?;m.audio.start_stream()?}
            paused=false;
        }
        if !paused {
            if let Some(p)=&mut playback {p.collect(origin,written,&mut mix).map_err(|e|format!("playback: {e}"))?}
            if let Some(m)=&mut mic {m.collect(origin,written,&mut mix).map_err(|e|format!("microphone: {e}"))?}
        }
        let until=(now-origin)*RATE/10_000_000-if stopped{0}else{RATE/8};
        while written<until {
            wav.write_sample(mix.pop_front().unwrap_or(0).clamp(-32768,32767) as i16)?;
            written+=1;
        }
        if written-last>=RATE/2 || stopped {
            println!("LEVEL {} {} {}",written,playback.as_ref().map_or(0,|p|p.peak),mic.as_ref().map_or(0,|m|m.peak));
            if let Some(p)=&mut playback {p.peak=0}
            if let Some(m)=&mut mic {m.peak=0}
            last=written;
            wav.flush()?;
        }
        if stopped{break}
        thread::sleep(Duration::from_millis(10));
    }
    wav.finalize()?;
    unsafe{CloseHandle(handle);}
    Ok(())
}
fn main(){if let Err(e)=run(){eprintln!("{e}");std::process::exit(1)}}
