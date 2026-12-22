import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {fileURLToPath} from 'node:url';
import {randomBytes,randomUUID,createHash,timingSafeEqual} from 'node:crypto';
import {spawn,execFile as execFileCallback} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {word,reconcile,itemDetail} from './minutes.mjs';
import {fail,extract,transcript,infer,feishu,mediaType,endpoint} from './logic.mjs';

const root=path.dirname(fileURLToPath(import.meta.url));
const execFile=promisify(execFileCallback);
export const ips=()=>Object.values(os.networkInterfaces()).flat().filter(x=>x.family==='IPv4' && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.address)).map(x=>x.address);
const ps=(name,args=[])=>execFile('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(root,'tools',name),...args],{windowsHide:true,timeout:8000,encoding:'utf8'});
const key=()=>randomBytes(32).toString('base64url');
const digest=x=>createHash('sha256').update(x).digest('hex');
const same=(a,b)=>timingSafeEqual(Buffer.from(digest(String(a))),Buffer.from(digest(String(b))));
const read=(file,fallback)=>fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'')):fallback;
const write=(file,obj)=>{fs.writeFileSync(file+'.new',JSON.stringify(obj));fs.renameSync(file+'.new',file);};
const audio=path.join(root,'bin','meeting-capture.exe');
const limit=128*1024*1024;
const ensureWritable=directory=>{
  fs.mkdirSync(directory,{recursive:true});
  const probe=path.join(directory,'.write-test-'+process.pid+'-'+Date.now());
  fs.writeFileSync(probe,'ok',{flag:'wx'});
  fs.unlinkSync(probe);
  return path.resolve(directory);
};
const wavInfo=(file,strict=false)=>{
  const stat=fs.statSync(file),header=Buffer.alloc(44),fd=fs.openSync(file,'r');
  try {
    if(stat.size<44 || fs.readSync(fd,header,0,44,0)!==44 ||
      header.toString('ascii',0,4)!=='RIFF' || header.toString('ascii',8,12)!=='WAVE' ||
      header.toString('ascii',36,40)!=='data') fail('录音文件不是有效 WAV',422);
    const format=header.readUInt16LE(20),channels=header.readUInt16LE(22);
    const sampleRate=header.readUInt32LE(24),bitsPerSample=header.readUInt16LE(34);
    const dataBytes=Math.min(header.readUInt32LE(40),stat.size-44);
    if(format!==1 || channels<1 || channels>2 || sampleRate<8000 || sampleRate>192000 || bitsPerSample!==16 ||
      dataBytes<=0 || dataBytes%2!==0) fail('录音 WAV 格式无效或没有音频数据',422);
    if(strict && (channels!==1 || sampleRate!==44100)) fail('录音 WAV 声道或采样率无效',422);
    return {channels,sampleRate,bitsPerSample,dataBytes,duration:dataBytes/(sampleRate*channels*(bitsPerSample/8))};
  } finally { fs.closeSync(fd); }
};
const cookie=(req,name)=>(req.headers.cookie||'').split('; ').find(x=>x.startsWith(name+'='))?.slice(name.length+1)||'';
const authorize=b=>{if(b.consent!==true) fail('请先确认本次会议的录制或导出授权',403);};
async function body(req,max) {
  if(Number(req.headers['content-length'])>max) fail('文件过大',413);
  let size=0; const parts=[];
  for await(const chunk of req){if((size+=chunk.length)>max) fail('文件过大',413); parts.push(chunk);}
  return Buffer.concat(parts);
}
export async function launch({dir=path.join(root,'.private'),port=43217,ip='',phonePort=43218,desktopSession='',inspectCall,asrProvider}={}) {
  if(asrProvider!==undefined && typeof asrProvider!=='function') throw new TypeError('asrProvider 必须是函数');
  await ps('private.ps1',['-Path',dir]);
  const lockFile=path.join(dir,'server.lock');
  if(fs.existsSync(lockFile)){
    const pid=Number(fs.readFileSync(lockFile,'utf8'));
    let alive=false;try{process.kill(pid,0);alive=true;}catch{}
    if(alive) fail('同一资料目录的主机已经运行');
    fs.unlinkSync(lockFile);
  }
  fs.writeFileSync(lockFile,String(process.pid),{flag:'wx'});
  const recordsPath=path.join(dir,'records.json'), devicesPath=path.join(dir,'devices.json');
  const settingsPath=path.join(dir,'settings.json');
  const cfg=read(path.join(dir,'providers.json'),{}), docs=read(recordsPath,[]), devices=read(devicesPath,[]);
  const settings=read(settingsPath,{});
  const legacyDetection=read(path.join(dir,'detection.json'),{});
  let recordingDir=ensureWritable(settings.recordingDir||dir);
  let documentDir=ensureWritable(settings.documentDir||dir);
  const sampleRows=read(path.join(root,'sample','transcript.json'));
  const demo={id:'sample',name:'设计试用评审',source:'内置示例 · 合成语音',created:'',mime:'audio/wav',ext:'wav',segments:sampleRows,items:extract(sampleRows)};
  const byId=id=>{const d=id==='sample'?demo:docs.find(r=>r.id===id);if(!d) fail('会议不存在',404);return d;};
  const mediaFile=d=>d.id==='sample'?path.join(root,'sample','meeting.wav'):d.mediaPath||path.join(dir,d.id+'.'+d.ext);
  const publicDoc=d=>{const {mediaPath,...safe}=d;return safe;};
  let rev=1,hostSession=desktopSession||key(),bootstrap=desktopSession?'':key(),pair=null,lan='',job=null,detect=false,scanBusy=false,targets=[],lastScan=0,heartbeat=0,notice='',revisionGuard=new Set();
  let mini=null,armed=null,autoCloud=false;
  const recorded=new Map(),preferences=path.join(dir,'detection.json');
  const savedTarget=typeof settings.target==='object' && settings.target ? {pid:Number(settings.target.pid),birth:String(settings.target.birth||'')} : null;
  let preferredTarget=savedTarget?.pid>0 && savedTarget.birth ? savedTarget : null;
  let targetPreferenceSource=settings.targetSource==='auto'?'auto':'user';
  let micPreference=settings.mic===undefined?true:settings.mic===true;
  let computerSoundPreference=settings.computerSound===undefined?true:settings.computerSound===true;
  let autoRecord=!!desktopSession && settings.autoRecord!==false;
  detect=!!desktopSession && (settings.detectionEnabled===undefined
    ? (legacyDetection.enabled===undefined ? true : legacyDetection.enabled===true)
    : settings.detectionEnabled===true);
  const savePreferences=()=>{
    write(settingsPath,{...settings,recordingDir,documentDir,detectionEnabled:detect,target:preferredTarget,targetSource:targetPreferenceSource,mic:micPreference,computerSound:computerSoundPreference,...(desktopSession?{autoRecord}:{})});
    write(preferences,{enabled:detect,target:preferredTarget,targetSource:targetPreferenceSource,mic:micPreference,computerSound:computerSoundPreference});
  };
  const syncTargetPreference=()=>{
    const matching=preferredTarget&&targets.find(t=>t.pid===preferredTarget.pid && t.birth===preferredTarget.birth);
    const next=matching && targetPreferenceSource==='user' ? {pid:matching.pid,birth:matching.birth} : targets.length===1 ? {pid:targets[0].pid,birth:targets[0].birth} : null;
    const nextSource=next && targets.length===1 && !matching ? 'auto' : targetPreferenceSource;
    if(JSON.stringify(next)!==JSON.stringify(preferredTarget) || nextSource!==targetPreferenceSource){preferredTarget=next;targetPreferenceSource=nextSource;savePreferences();}
  };
  const inspectTargets=typeof inspectCall==='function' ? inspectCall : ()=>ps('inspect-call.ps1');
  if(detect)heartbeat=Date.now();
  const callKey=t=>t.pid+':'+t.birth;
  // Chat clients also have non-meeting windows. Only dedicated clients start on open.
  const canAutoRecord=t=>t.inCall || /^(wemeetapp|TencentMeeting|DingTalkMeeting|LarkMeetings)$/i.test(t.app);
  function updateCalls(){
    for(const [key,wasInCall] of recorded){
      const t=targets.find(x=>callKey(x)===key);
      if(!t || (t.inCall && !wasInCall && !job))recorded.delete(key);
      else recorded.set(key,t.inCall);
    }
  }
  const profile=path.join(dir,'browser');
  // Device scans also increment rev. Only refresh the cross-meeting list on a record change.
  let recordsRev=0;
  const save=()=>{write(recordsPath,docs);rev++;recordsRev++;};
  function add(name,source,rows,bytes,format,id=randomUUID(),nameSource='temporary',mediaPath=''){
    const d={id,name:String(name||'未命名会议').slice(0,120),nameSource,source,created:new Date().toISOString(),...format,segments:rows,items:extract(rows)};
    if(mediaPath)d.mediaPath=path.resolve(mediaPath);
    if(bytes){
      d.mediaPath=path.join(recordingDir,id+'.'+d.ext);
      fs.writeFileSync(d.mediaPath,bytes,{flag:'wx'});
    }
    docs.unshift(d);
    try{save();}catch(e){docs.shift();throw e;}
    return d;
  }
  // A terminated recorder may have flushed valid PCM before its index was saved.
  for(const storage of [...new Set([path.resolve(dir),path.resolve(recordingDir)])]){
    for(const name of fs.readdirSync(storage)){
    const m=/^([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.wav$/.exec(name);
    if(!m || docs.some(d=>d.id===m[1]))continue;
    const f=path.join(storage,name), header=Buffer.alloc(44),fd=fs.openSync(f,'r');
    let duration;
    try{
      if(fs.readSync(fd,header,0,44,0)!==44 || header.toString('ascii',0,4)!=='RIFF' || header.toString('ascii',8,12)!=='WAVE' || header.toString('ascii',36,40)!=='data' || header.readUInt32LE(24)!==44100 || header.readUInt16LE(22)!==1 || header.readUInt16LE(34)!==16)continue;
      const count=Math.min(header.readUInt32LE(40),fs.fstatSync(fd).size-44);
      if(count<=0)continue;
      duration=count/88200;
    }finally{fs.closeSync(fd);}
    add('恢复的本机录音','中断恢复 · 已写盘片段',[],null,{ext:'wav',mime:'audio/wav',duration,channels:1,sampleRate:44100,bitsPerSample:16,processing:'请核对中断位置并补转写',stopReason:'异常退出，末尾可能缺失'},m[1],'temporary',f);
    }
  }
  function stop(reason){
    if(!job || job.stopping) return;
    job.stopping=true;job.reason=reason;job.child.stdin.end('stop\n');rev++;
    const child=job.child;
    const timer=setTimeout(()=>{if(child.exitCode===null)child.kill();},2500);timer.unref();
  }
  function applySummary(d,result){
    reconcile(d,d.segments,result.items);
    if(result.title && ['temporary','model'].includes(d.nameSource)){d.name=result.title;d.nameSource='model';}
  }
  function processing(d,stage,message,error=''){
    d.processingStage=stage;
    d.processing=message;
    d.processingError=error;
    d.processingUpdatedAt=new Date().toISOString();
  }
  function transcribe(d,sizeError){
    const file=mediaFile(d);
    if(fs.statSync(file).size>25*1024*1024)fail(sizeError,413);
    return infer('asr',cfg.asr,d,fs.readFileSync(file),asrProvider);
  }
  async function draft(d){
    revisionGuard.add(d.id);
    let stage='transcribing';
    try{
      processing(d,stage,'正在生成时间戳转写');save();
      if(!asrProvider && !cfg.asr?.model)fail('ASR 未配置，请导入时间戳转写或配置后重试',409);
      const rows=await transcribe(d,'录音超过单次 ASR 大小限制，请导入分段转写');
      reconcile(d,rows,extract(rows));processing(d,'transcript-ready','转写已保存');save();
      if(!cfg.llm?.model){
        processing(d,'summary-unavailable','转写已保存，纪要模型未配置','纪要模型未配置，请配置后重试');
        notice=d.processing;
        save();
        return;
      }
      stage='summarizing';
      processing(d,stage,'正在生成会议纪要');save();
      applySummary(d,await infer('llm',cfg.llm,d));
      processing(d,'complete',d.items.length?'会议纪要已保存':'会议纪要已保存，未识别决定或行动项');
      notice=d.processing;
    }catch(e){
      const message=e.status?e.message:'服务连接失败';
      const failedStage=stage==='summarizing'?'summary-failed':'transcription-failed';
      processing(d,failedStage,stage==='summarizing'?'纪要生成失败：'+message:'转写失败：'+message,message);
      notice=d.processing;
    }finally{
      save();
      revisionGuard.delete(d.id);
    }
  }
  function startCapture(target,mic,simulator,autoCloud=false,manualUnverified=false,computerSound=true) {
    if(job) fail('已有录音进行中',409);
    const id=randomUUID(), file=path.join(recordingDir,id+'.wav');
    const mode=simulator?'fixture:'+simulator.local.pid:computerSound?(mic?'mic':'no-mic'):(mic?'mic-no-computer':'no-computer');
    const child=spawn(audio,[String(target.pid),mode,file],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    const j=job={child,id,target,simulator,mic,computerSound,ready:false,started:Date.now(),frames:0,levels:[0,0],peaks:[0,0],marks:[],reason:'会议进程结束或录音时限已到'};
    j.manualUnverified=manualUnverified;
    if(!simulator)recorded.set(callKey(target),target.inCall);
    j.gaps=[];j.paused=false;
    child.stdin.on('error',()=>{}); let error='';
    child.stderr.on('data',b=>{error=(error+b).slice(-200);});
    createInterface({input:child.stdout}).on('line',line=>{
      if(line==='READY'){j.ready=true;j.started=Date.now();simulator?.stdin.end('play\n');simulator?.local.stdin.end('play\n');rev++;}
      const m=/^LEVEL (\d+) (\d+) (\d+)$/.exec(line);
      if(m){j.frames=Number(m[1]);j.levels=m.slice(2).map(Number);j.peaks=j.levels.map((n,i)=>Math.max(n,j.peaks[i]));}
    });
    child.on('error',()=>{error='无法启动采集程序';});
    child.on('close',code=>{
      if (simulator && simulator.exitCode===null) simulator.kill();
      if(simulator?.local && simulator.local.exitCode===null)simulator.local.kill();
      if(j.ready && fs.existsSync(file) && fs.statSync(file).size>44){
        try {
          const audioFormat=wavInfo(file,true),duration=audioFormat.duration;
          if(j.paused)j.gaps.at(-1).end=duration;
          const rows=simulator?sampleRows.filter((s,i)=>j.peaks[i%2===0?1:0]>0 && s.end<=duration && !j.gaps.some(g=>g.start<s.end && g.end>s.start)):[];
          const d=add(simulator?'模拟会议录音':target.app+' 会议录音',simulator?'模拟会议 · 双进程合成语音 · 随附脚本转写':'Windows 授权录音',rows,null,{ext:'wav',mime:'audio/wav',...audioFormat,peaks:j.peaks,mic,computerSound:j.computerSound,marks:j.marks,gaps:j.gaps,stopReason:code===0?j.reason:'采集中断：'+error.trim(),processingStage:autoCloud?'queued':'awaiting-transcription',processing:simulator&&!autoCloud?'模拟脚本草稿':autoCloud?'等待转写任务':'等待导入或手动转写',processingError:autoCloud?'':'未启用自动转写'},id,'temporary',file);
          notice=d.stopReason+'，录音已保存';
          if(autoCloud)void draft(d);
        }
        catch(e){notice='索引写入失败，原始 WAV 保留于私有目录：'+e.message;}
      } else notice='采集失败或没有音频。'+error.trim()+' 请检查设备和 Windows 隐私权限，或导入授权录音。';
      job=null;rev++;
    });
    heartbeat=Date.now();rev++;
  }
  async function scan(){
    if(!detect || scanBusy) return;
    scanBusy=true;
    try {
      const inspected=await inspectTargets();
      const stdout=typeof inspected==='string'?inspected:inspected.stdout;
      if(!detect || closed)return;
      targets=JSON.parse(stdout.replace(/^\uFEFF/,'')||'[]');lastScan=Date.now();
      syncTargetPreference();
      updateCalls();
      if(armed && (!targets.some(t=>t.pid===armed.pid && t.birth===armed.birth) || armed.expires<Date.now()))armed=null;
      if(armed && !job){
        const t=targets.find(t=>t.pid===armed.pid && t.birth===armed.birth && t.inCall);
        if(t){const a=armed;armed=null;startCapture(t,a.mic,null,a.autoCloud,false,a.computerSound);}
      }else if(autoRecord && !job && (micPreference || computerSoundPreference)){
        const candidates=targets.filter(canAutoRecord);
        const t=targetPreferenceSource==='user' && preferredTarget
          ? candidates.find(x=>callKey(x)===callKey(preferredTarget))
          : candidates.length===1 ? candidates[0] : null;
        if(t && !recorded.has(callKey(t)))startCapture(t,micPreference,null,autoCloud,!t.inCall,computerSoundPreference);
      }
      if(job && !job.simulator){
        const t=targets.find(t=>callKey(t)===callKey(job.target));
        if(t?.inCall)job.manualUnverified=false;
        else if(!t || !job.manualUnverified)stop('会议窗口已消失');
      }
    } catch{ targets=[];lastScan=0;armed=null;if(job && !job.simulator)stop('无法核实参会状态'); }
    finally{scanBusy=false;rev++;}
  }
  function expire(){
    for(const d of docs)if(!d.expired && d.expires && Date.parse(d.expires)<=Date.now()){
      try{fs.rmSync(mediaFile(d),{force:true});d.expired=true;save();}catch{notice='录音到期清理失败，请核对文件占用';}
    }
  }
  expire();
  const timer=setInterval(()=>{expire();if(Date.now()-heartbeat>10000){armed=null;if(job)stop('主机控制页已断开');if(detect){detect=false;targets=[];rev++;}}},500);
  const scanner=setInterval(scan,3000);
  const serve=isPhone=>async(req,res)=>{
    res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
    const json=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));};
    try{
      const addr=req.socket.address();
      const expected=`${isPhone?'https':'http'}://${addr.address}:${addr.port}`;
      if(req.headers.host!==expected.split('//')[1]) fail('主机地址无效',403);
      if(req.method==='POST' && req.headers.origin!==expected) fail('请求来源无效',403);
      const p=new URL(req.url,expected).pathname, post=req.method==='POST';
      if(!post && !['GET','HEAD'].includes(req.method)) fail('方法无效',405);
      if(!post && ['/','/app.js','/style.css','/qrcode.js','/panels.js'].includes(p)) {
        const f=p==='/'?'index.html':p.slice(1);
        res.writeHead(200,{'Content-Type':f.endsWith('.js')?'text/javascript; charset=utf-8':f.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8'});return res.end(fs.readFileSync(path.join(root,'web',f)));
      }
      const parse=async()=>{try{return JSON.parse((await body(req,3200000)).toString());}catch(e){if(e.status)throw e;fail('JSON 格式错误');}};
      const host=!isPhone && same(cookie(req,'host'),hostSession);
      const device=isPhone && devices.find(d=>d.hash===digest(cookie(req,'__Host-paired')) && d.expires>Date.now());
      if(post && p==='/api/login' && !isPhone){
        const b=await parse();if(!bootstrap || !same(b.token,bootstrap))fail('请使用启动窗口中的主机入口',403);
        bootstrap='';res.setHeader('Set-Cookie',`host=${hostSession}; Path=/; HttpOnly; SameSite=Strict`);return json({ok:true});
      }
      if(post && p==='/api/pair' && isPhone){
        const b=await parse();
        if(!pair || Date.now()>pair.until || pair.left--<=0 || !same(pair.code,b.code)) fail('配对码错误、已用或已过期',403);
        pair=null;const secret=key();
        devices.push({id:randomUUID(),label:String(b.label||'Safari').slice(0,50),hash:digest(secret),expires:Date.now()+30*86400000});
        write(devicesPath,devices);rev++;
        res.setHeader('Set-Cookie',`__Host-paired=${secret}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000`);return json({ok:true});
      }
      if(!host && !device) fail(isPhone?'请使用主机配对码':'请从 Windows 启动入口打开',401);
      if(!post && p==='/api/state'){
        if(host)heartbeat=Date.now();
        return json({rev,recordsRev,host,lan,active:job?{ready:job.ready,paused:job.paused,fixture:!!job.simulator,stopping:!!job.stopping,app:job.target.app,mic:job.mic,computerSound:job.computerSound,levels:job.levels,started:job.started,marks:job.marks}:null,notice,
          armed:host&&!!armed,detect:host&&detect,scanFresh:host&&detect&&Date.now()-lastScan<=5000,targets:host?targets.map(({pid,birth,app,inCall})=>({pid,birth,app,inCall})):[],preferences:{mic:micPreference,computerSound:computerSoundPreference,target:preferredTarget,autoRecord,autoCloud},providers:{asr:!!asrProvider||!!cfg.asr?.model,llm:!!cfg.llm?.model,feishu:!!cfg.feishuToken},
          devices:host?devices.filter(d=>d.expires>Date.now()).map(({id,label})=>({id,label})):[],meetings:[...docs,demo].map(({id,name,source,created,category})=>({id,name,source,created,category:category||''}))});
      }
      const match=p.match(/^\/api\/(meeting|media|word)\/(sample|[0-9a-f-]{36})$/);
      if(!post && match){
        const d=byId(match[2]);
        if(match[1]==='meeting')return json(publicDoc(d));
        if(match[1]==='word'){
          const bytes=await word(d,new URL(req.url,expected).searchParams.get('transcript')==='1');
          res.writeHead(200,{'Content-Type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','Content-Disposition':`attachment; filename="minutes.docx"; filename*=UTF-8''${encodeURIComponent(d.name)}.docx`,'X-Document-Directory':encodeURIComponent(documentDir)});return res.end(bytes);
        }
        if(d.expired)fail('录音已到期',410);
        const file=mediaFile(d), size=fs.statSync(file).size;
        const info=d.ext==='wav'?wavInfo(file):null;
        let start=0,end=size-1,status=200;
        if(req.headers.range){
          const m=/^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
          if(!m || (!m[1]&&!m[2]))fail('无效播放范围',416);
          if(!m[1])start=Math.max(0,size-Number(m[2]));else{start=Number(m[1]);if(m[2])end=Math.min(end,Number(m[2]));}
          if(start>end || start>=size)fail('播放范围越界',416);
          status=206;res.setHeader('Content-Range',`bytes ${start}-${end}/${size}`);
        }
        if(info){
          res.setHeader('X-Audio-Channels',String(info.channels));
          res.setHeader('X-Audio-Sample-Rate',String(info.sampleRate));
          res.setHeader('X-Audio-Bits',String(info.bitsPerSample));
        }
        res.writeHead(status,{'Content-Type':d.mime,'Accept-Ranges':'bytes','Content-Length':end-start+1});
        if(req.method==='HEAD')return res.end();
        const stream=fs.createReadStream(file,{start,end});res.on('close',()=>stream.destroy());stream.on('error',()=>res.destroy());return stream.pipe(res);
      }
      if(post && p==='/api/mark'){
        if(!host)fail('仅主机可执行',403);
        if(!job?.ready || job.stopping || job.marks.length>=1000)fail('当前无法标记',409);
        job.marks.push(job.frames/44100);rev++;return json({ok:true});
      }
      if(!host) fail('仅主机可执行',403);
      if(!post && p==='/api/todos'){
        const todos=[];
        for(const d of docs)for(const [index,item] of (d.items||[]).entries()){
          if(item.kind!=='行动项')continue;
          const row=d.segments[item.segment];
          const linked=!item.needsReview && item.quote?.trim() && row?.text.includes(item.quote);
          todos.push({id:d.id,name:d.name,category:d.category?.trim()||'',index,item,
            start:linked && Number.isFinite(row.start) && row.start>=0?row.start:null,expired:!!d.expired});
        }
        return json(todos);
      }
      if(p==='/api/providers' && req.method==='GET'){
        return json(Object.fromEntries(['asr','llm'].map(kind=>{
          const provider=cfg[kind]||{};
          let base='';try{if(provider.base)base=endpoint(provider,'');}catch{}
          return [kind,{base,model:provider.model||'',hasKey:!!provider.key}];
        })));
      }
      if(p==='/api/settings' && req.method==='GET'){
        const check=directory=>{try{ensureWritable(directory);return {path:directory,writable:true};}catch(e){return {path:directory,writable:false,error:e.message};}};
        return json({recording:check(recordingDir),documents:check(documentDir),legacy:path.resolve(dir),preferences:{mic:micPreference,computerSound:computerSoundPreference,target:preferredTarget}});
      }
      if(!post)fail('不存在',404);
      if(p==='/api/import'){
        const bytes=await body(req,limit+4000000);
        const form=await new Response(bytes,{headers:{'Content-Type':req.headers['content-type']||''}}).formData();
        authorize({consent:form.get('consent')==='yes'});
        const media=form.get('media');if(!media || typeof media.arrayBuffer!=='function' || !media.size || media.size>limit)fail('需要 128 MiB 以内的录音');
        const data=Buffer.from(await media.arrayBuffer()),rows=transcript(String(form.get('transcript')||''));
        const platform=['腾讯会议','钉钉','飞书','其他'].includes(form.get('platform'))?form.get('platform'):'其他';
        const name=String(form.get('name')||'').trim();
        return json({id:add(name||media.name,'授权导入 · '+platform,rows,data,mediaType(data),undefined,name?'manual':'temporary').id});
      }
      const b=await parse();
      if(p==='/api/settings'){
        const nextRecording=Object.hasOwn(b,'recordingDir')?String(b.recordingDir).trim():recordingDir;
        const nextDocuments=Object.hasOwn(b,'documentDir')?String(b.documentDir).trim():documentDir;
        if(!nextRecording || !nextDocuments || nextRecording.length>4096 || nextDocuments.length>4096)fail('保存目录无效');
        try {
          recordingDir=ensureWritable(nextRecording);
          documentDir=ensureWritable(nextDocuments);
        } catch { fail('保存目录不可写，请选择本机可写文件夹',409);
        }
        if(Object.hasOwn(b,'target')){
          if(b.target===null){preferredTarget=null;targetPreferenceSource='user';}
          else if(typeof b.target==='object' && Number.isInteger(Number(b.target.pid)) && String(b.target.birth||'')){preferredTarget={pid:Number(b.target.pid),birth:String(b.target.birth)};targetPreferenceSource='user';}
          else fail('浼氳绐楀彛鏃犳晥');
        }
        if(Object.hasOwn(b,'mic'))micPreference=b.mic===true;
        if(Object.hasOwn(b,'computerSound'))computerSoundPreference=b.computerSound!==false;
        if(desktopSession && Object.hasOwn(b,'autoRecord')){
          autoRecord=b.autoRecord===true;
          if(autoRecord)armed=null;
        }
        if(desktopSession && Object.hasOwn(b,'autoCloud'))autoCloud=b.autoCloud===true;
        savePreferences();
        rev++;
        return json({recording:{path:recordingDir,writable:true},documents:{path:documentDir,writable:true},legacy:path.resolve(dir),preferences:{mic:micPreference,computerSound:computerSoundPreference,target:preferredTarget}});
      }
      if(p==='/api/providers'){
        if(!['asr','llm'].includes(b.kind))fail('服务类型无效');
        const previous=cfg[b.kind]||{};
        const base=String(b.base||'').trim(),model=String(b.model||'').trim(),secret=String(b.key||'').trim();
        if(secret && b.clearKey)fail('请选择填写新密钥或清除旧密钥其中一项');
        if(base.length>2048 || model.length>200 || secret.length>8192 || (model && !base))fail('请检查服务地址与模型名称');
        if(base){try{endpoint({base},'');}catch{fail('服务地址需为 HTTP(S) 地址，不含登录信息、查询参数或锚点');}}
        if(previous.key && previous.base?.replace(/\/$/,'')!==base.replace(/\/$/,'') && !secret && !b.clearKey)fail('更换服务地址时，请填写新密钥或勾选清除旧密钥');
        const next={...previous,base,model,key:b.clearKey?'':secret||previous.key||''};
        write(path.join(dir,'providers.json'),{...cfg,[b.kind]:next});
        cfg[b.kind]=next;rev++;return json({ok:true});
      }
      if(p==='/api/network'){
        if(!desktopSession)fail('请从桌面窗口连接',403);
        if(networkBusy)fail('正在切换网络，请稍后重试',409);
        networkBusy=true;
        try {await bindMobile(String(b.ip||''));}
        catch(e){if(e.status)throw e;fail('手机连接未启用，请检查网卡及 43218 端口',409);}
        finally{networkBusy=false;}
        return json({lan});
      }
      if(p==='/api/mini'){
        if(!job?.ready || job.stopping)fail('请在录音中收起窗口',409);
        if(!mini){
          mini=spawn('powershell.exe',['-STA','-NoProfile','-ExecutionPolicy','Bypass','-File',path.join(root,'tools','mini.ps1')],{windowsHide:true,stdio:['pipe','ignore','ignore']});
          mini.stdin.on('error',()=>{});mini.stdin.end(JSON.stringify({profile,host:expected,cookie:hostSession})+'\n');
          mini.on('error',()=>{});mini.on('close',code=>{mini=null;if(code){notice='请从快捷启动的专用 Edge 窗口收起';rev++;}});
        }
        return json({ok:true});
      }
      if(p==='/api/detect'){detect=b.enabled===true;savePreferences();if(detect){heartbeat=Date.now();void scan();}else{armed=null;targets=[];lastScan=0;if(job && !job.simulator)stop('检测已关闭');}rev++;return json({ok:true});}
      if(p==='/api/arm'){
        if(b.cancel){armed=null;rev++;return json({ok:true});}
        authorize(b);
        if(job || !detect || Date.now()-lastScan>5000 || !targets.some(t=>t.pid===b.pid && t.birth===b.birth && !t.inCall))fail('请先选择已打开且尚未入会的客户端',409);
        armed={pid:b.pid,birth:b.birth,mic:b.mic===undefined?micPreference:b.mic===true,computerSound:b.computerSound===undefined?computerSoundPreference:b.computerSound!==false,autoCloud:b.autoCloud===true,expires:Date.now()+120000};rev++;return json({ok:true});
      }
      if(p==='/api/stop'){stop('已手动停止');return json({ok:true});}
      if(p==='/api/pause'){
        if(!job?.ready || job.stopping)fail('当前无法暂停',409);
        if(job.paused!==!!b.paused){
          job.paused=!!b.paused;job.child.stdin.write(job.paused?'pause\n':'resume\n');
          const t=(Date.now()-job.started)/1000;
          if(job.paused)job.gaps.push({start:t,end:null,reason:'手动暂停'});else job.gaps.at(-1).end=t;
          rev++;
        }
        return json({ok:true});
      }
      if(p==='/api/start'){
        if(b.demo===true)authorize(b);
        if(job)fail('已有录音进行中',409);
        const mic=b.mic===undefined?micPreference:b.mic===true;
        const computerSound=b.computerSound===undefined?computerSoundPreference:b.computerSound!==false;
        if(b.demo===true){
          const player=name=>{const c=spawn(audio,['demo',path.join(root,'sample',name)],{windowsHide:true,stdio:['pipe','ignore','ignore']});c.on('error',()=>{});c.stdin.on('error',()=>{});return c;};
          const sim=player('remote.wav');sim.local=player('local.wav');
          if(!sim.pid)fail('模拟程序启动失败',500);
          startCapture({pid:sim.pid,app:'模拟会议'},false,sim,b.autoCloud===true);
        }else{
          const t=targets.find(x=>x.pid===b.pid && x.birth===b.birth);
          if(!detect || !t || Date.now()-lastScan>5000)fail('会议窗口或检测结果已变化，请重新选择并核实',409);
          if(b.callId || (!t.inCall && b.manualConfirmed!==true))fail('参会状态已变化，请重新选择会议窗口',409);
          if(!mic && !computerSound)fail('请至少选择一种录音来源',409);
          startCapture(t,mic,null,b.autoCloud===true,!t.inCall,computerSound);
        }
        armed=null;
        return json({ok:true});
      }
      if(p==='/api/code'){
        if(!lan) fail('请先使用手机配对启动方式',409);
        pair={code:randomBytes(6).toString('hex'),until:Date.now()+120000,left:5};return json({code:pair.code,until:pair.until});
      }
      if(p==='/api/revoke'){const i=devices.findIndex(d=>d.id===b.id);if(i>=0){devices.splice(i,1);write(devicesPath,devices);rev++;}return json({ok:true});}
      if(p==='/api/cloud'){
        authorize(b);const {rows,bytes}=await feishu(cfg.feishuToken,b.minute);
        return json({id:add(b.name||'飞书妙记','飞书官方授权拉取',rows,bytes,mediaType(bytes),undefined,b.name?'manual':'temporary').id});
      }
      if(p==='/api/metadata'){
        const d=byId(b.id);if(d.id==='sample')fail('内置示例为只读');
        const {name,category}=b;
        if(typeof name!=='string'||!name.trim()||name.length>120||typeof category!=='string'||category.length>40||/[\x00-\x1f]/.test(name+category))fail('请检查名称和分类');
        if(b.originalCategory!==(d.category||''))fail('分类已更新，请重新打开',409);
        if(name.trim()!==b.originalName){
          if(d.nameSource==='manual' && d.name!==b.originalName)fail('名称已更新，请重新打开',409);
          d.name=name.trim();d.nameSource='manual';
        }
        d.category=category.trim();save();return json({ok:true});
      }
      if(['/api/asr','/api/llm','/api/map','/api/subtitles','/api/edit','/api/todos','/api/correct','/api/retention'].includes(p)){
        const d=byId(b.id);
        if(d.id==='sample')fail('内置示例为只读');
        if(revisionGuard.has(d.id))fail('会议正在处理，请稍后重试',409);
        revisionGuard.add(d.id);
        const kind=p==='/api/asr'?'asr':p==='/api/llm'?'llm':'';
        let processingStarted=false;
        try {
          if(p==='/api/edit' || p==='/api/todos'){
            const item=Number.isInteger(b.index)?d.items[b.index]:null;
            if(!item || b.original!==JSON.stringify(item))fail(p==='/api/todos'?'待办已更新，请核对后再操作':'条目已变化，请重新打开校订',409);
            if(p==='/api/todos'){
              if(item.kind!=='行动项' || typeof b.completed!=='boolean')fail('需要有效的行动项和完成状态');
              d.items[b.index]={...item,completed:b.completed};
              try{save();}catch(e){d.items[b.index]=item;throw e;}
              return json({ok:true});
            }
            if(typeof b.text!=='string' || !b.text.trim() || b.text.length>16000)fail('需要有效正文');
            item.originalDetail=itemDetail(item);
            Object.assign(item,{text:b.text.trim(),owner:String(b.owner||'待确认').slice(0,120),date:String(b.date||'待确认').slice(0,120),reviewed:true});
          }else if(p==='/api/correct'){
            const s=d.segments[b.index];
            if(!s || b.original!==s.text || typeof b.text!=='string' || !b.text.trim() || b.text.length>16000)fail('逐字稿已变化或文本无效',409);
            const corrected=b.undo?s.previous:b.text.trim();if(!corrected)fail('没有可撤销的校订');
            s.previous=s.text;s.text=corrected;
            for(const i of d.items.filter(i=>i.segment===b.index))i.needsReview=true;
          }else if(p==='/api/retention'){
            if(!Number.isInteger(b.days)||b.days<1||b.days>3650||d.expired)fail('保留天数需为 1 至 3650');
            d.expires=new Date(Date.now()+b.days*86400000).toISOString();
          }else if(p==='/api/map'){
            if(!b.from || !d.segments.some(s=>s.speaker===b.from) || typeof b.to!=='string' || !b.to.trim())fail('需要已有说话人和本次确认的姓名');
            d.segments=d.segments.map(s=>s.speaker===b.from?{...s,speaker:b.to.trim().slice(0,100)}:s);
            d.speakersEdited=true;
          }else if(p==='/api/subtitles'){
            authorize(b);const rows=transcript(b.text);reconcile(d,rows,extract(rows));delete d.speakersEdited;
            processing(d,'transcript-ready','已应用转写');
          }else {
            authorize(b);const kind=p.slice(5);
            processingStarted=true;
            processing(d,kind==='asr'?'transcribing':'summarizing',kind==='asr'?'正在生成时间戳转写':'正在生成会议纪要');save();
            if(kind==='asr'){
              const result=await transcribe(d,'ASR 单次上限 25 MiB');
              reconcile(d,result,extract(result));
              delete d.speakersEdited;
              processing(d,'transcript-ready','转写已保存');
            }else{
              applySummary(d,await infer('llm',cfg.llm,d));
              processing(d,'complete',d.items.length?'会议纪要已保存':'会议纪要已保存，未识别决定或行动项');
            }
          }
          save();return json({ok:true});
        }catch(e){
          if(kind && processingStarted){
            const message=e.status?e.message:'服务连接失败';
            processing(d,kind==='asr'?'transcription-failed':'summary-failed',kind==='asr'?'转写失败：'+message:'纪要生成失败：'+message,message);
            notice=d.processing;
            save();
          }
          throw e;
        }finally{revisionGuard.delete(d.id);}
      }
      fail('不存在',404);
    }catch(e){if(res.headersSent)return res.destroy();return json({error:e.status?e.message:'操作失败，请检查主机磁盘、网络和服务配置'},e.status||500);}
  };
  const local=http.createServer(serve(false));let mobile,networkBusy=false,closed=false;
  const listen=(s,p,h)=>new Promise((ok,no)=>{s.once('error',no);s.listen(p,h,()=>{s.off('error',no);ok();});});
  const disconnect=s=>new Promise(r=>{s.close(r);s.closeAllConnections();});
  async function bindMobile(next){
    if(next && !ips().includes(next))fail('请选择本机局域网私有 IPv4');
    if(next && mobile && mobile.address()?.address===next)return;
    let newer;
    if(next){
      const tls=path.join(dir,'tls-'+next);fs.mkdirSync(tls,{recursive:true});
      if(!fs.existsSync(path.join(tls,'server.pfx')))await ps('lan-cert.ps1',['-Ip',next,'-Directory',tls]);
      if(closed)fail('主机正在关闭');
      newer=https.createServer({pfx:fs.readFileSync(path.join(tls,'server.pfx')),minVersion:'TLSv1.2'},serve(true));
      await listen(newer,phonePort,next);
      if(closed){await disconnect(newer);fail('主机正在关闭');}
    }
    const previous=mobile;
    mobile=newer;lan=newer?`https://${next}:${newer.address().port}`:'';
    pair=null;rev++;
    if(previous)await disconnect(previous);
  }
  try{
    await listen(local,port,'127.0.0.1');
    if(ip)await bindMobile(ip);
  }catch(e){local.close();mobile?.close();clearInterval(timer);clearInterval(scanner);fs.unlinkSync(lockFile);throw e;}
  const host=`http://127.0.0.1:${local.address().port}`;
  return {url:host+'/#'+bootstrap,host,lan,profile,close:async()=>{
    closed=true;clearInterval(timer);clearInterval(scanner);stop('服务已关闭');
    if(job)await new Promise(r=>job.child.once('close',r));
    await Promise.all([local,mobile].filter(Boolean).map(s=>new Promise(r=>{s.close(r);s.closeAllConnections();})));
    fs.unlinkSync(lockFile);
  }};
}
if(process.argv[2]==='--desktop' && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const commands=createInterface({input:process.stdin,terminal:false});
  const lines=commands[Symbol.asyncIterator]();
  const {value:session}=await lines.next();
  if(!/^[a-f0-9]{64}$/.test(session||''))process.exit(1);
  try{
    const app=await launch({dir:process.env.MINUTES_DATA,ip:process.env.MINUTES_LAN||'',port:0,desktopSession:session});
    process.stdout.write(app.host+'\n');
    // EOF also finishes the WAV if the desktop process exits unexpectedly.
    while(true){const line=await lines.next();if(line.done || line.value==='exit')break;}
    await app.close();
  }catch{process.exitCode=1;}
  commands.close();process.stdin.destroy();
}else if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const app=await launch({dir:process.env.MINUTES_DATA||undefined,ip:process.env.MINUTES_LAN||process.argv[2]||'',port:Number(process.env.MINUTES_PORT||43217)});
  if(process.env.MINUTES_NO_OPEN==='1' && process.env.MINUTES_TEST_PIPE==='1' && !process.stdout.isTTY)process.stdout.write('Windows: '+app.url+'\n');
  else console.log('会记主窗口已启动');
  if(app.lan)console.log('Safari: '+app.lan);
  if(process.env.MINUTES_NO_OPEN!=='1'){
    const edge=path.join(process.env['ProgramFiles(x86)'],'Microsoft','Edge','Application','msedge.exe');
    if(fs.existsSync(edge))spawn(edge,['--user-data-dir='+app.profile,'--no-first-run','--disable-sync','--app='+app.url],{stdio:'ignore'}).unref();
    else spawn('rundll32.exe',['url.dll,FileProtocolHandler',app.url],{windowsHide:true,stdio:'ignore'}).unref();
  }
  process.on('SIGINT',async()=>{await app.close();process.exit();});
}
