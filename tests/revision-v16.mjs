import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import {X509Certificate,createHash} from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import tls from 'node:tls';
import {setTimeout as wait} from 'node:timers/promises';

const [folder,pid,mode]=process.argv.slice(2);
const data=path.resolve(folder,'.private');
async function until(fn,message,ms=20000){
  const end=Date.now()+ms;
  while(Date.now()<end){try{const result=await fn();if(result)return result;}catch{}await wait(120);}
  throw Error(message);
}
const port=await until(()=>fs.readFileSync(path.join(data,'desktop-webview/EBWebView/DevToolsActivePort'),'utf8').split('\n')[0],'WebView port');
const page=await until(async()=>(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>/^http:\/\/127\.0\.0\.1:/.test(t.url)),'GUI target');
const socket=new WebSocket(page.webSocketDebuggerUrl);
await new Promise(r=>socket.onopen=r);
let seq=0;const pending=new Map();
socket.onmessage=e=>{const m=JSON.parse(e.data);pending.get(m.id)?.(m);pending.delete(m.id);};
const js=async expression=>{
  const id=++seq;
  const msg=await new Promise(r=>{pending.set(id,r);socket.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,returnByValue:true,awaitPromise:true,userGesture:true}}));});
  if(msg.result.exceptionDetails)throw Error(msg.result.exceptionDetails.exception?.description||'UI evaluation failed');
  return msg.result.result.value;
};
const click=id=>js(`document.getElementById('${id}').click()`);
const native=(action,value='')=>execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','tests/window-v13.ps1',pid,'会记 · 会议纪要',action,value],{windowsHide:true});
const has=expr=>until(()=>js(expr),expr);
async function verifyMetadata(){
  let llmCalls=0,failNext=false,release,hold=false;
  const mock=http.createServer(async(req,res)=>{
    let buf='';for await(const chunk of req)buf+=chunk;
    const input=JSON.parse(buf);assert(input.messages[0].content.includes('title'));llmCalls++;
    if(failNext){res.writeHead(503);res.end();return;}
    if(hold)await new Promise(r=>release=r);
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({title:'上线排期评审',items:[]})}}]}));
  });
  await new Promise(r=>mock.listen(0,'127.0.0.1',r));
  try{
    const base='http://127.0.0.1:'+mock.address().port+'/v1';
    const id=await js(`(async()=>{const f=new FormData();f.append('media',await (await fetch('/api/media/sample')).blob(),'合成录音.wav');f.append('consent','yes');f.append('transcript',JSON.stringify((await api('meeting/sample')).segments));return (await api('import',f)).id})()`);
    await click('allMeetings');await js(`selectMeeting(${JSON.stringify(id)})`);await has(`doc.id===${JSON.stringify(id)} && doc.nameSource==='temporary'`);
    const generate=()=>js(`fetch('/api/llm',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({id:${JSON.stringify(id)},consent:true})}).then(r=>r.status)`);
    assert.equal(await generate(),409);
    await js(`api('providers',{kind:'llm',base:${JSON.stringify(base)},model:'本机合成模型'})`);
    failNext=true;assert.equal(await generate(),502);
    assert.equal(await js(`api('meeting/'+doc.id).then(x=>x.name)`),'合成录音.wav');
    failNext=false;assert.equal(await generate(),200);assert.equal(llmCalls,2);
    await has(`doc.name==='上线排期评审'`);
    hold=true;const running=generate();await until(()=>release,'delayed summary');
    await click('editMetadata');
    await js(`$('metadataName').value='人工确认的上线计划';$('metadataCategory').value='产品评审';$('metadataDialog').querySelector('[value=save]').click()`);
    await has(`doc.name==='人工确认的上线计划' && doc.category==='产品评审'`);
    release();assert.equal(await running,200);hold=false;assert.equal(await generate(),200);
    assert.equal(await js(`api('meeting/'+doc.id).then(x=>x.name)`),'人工确认的上线计划');
    await js(`$('categoryFilter').value='-';$('categoryFilter').dispatchEvent(new Event('change'))`);
    assert(!await js(`$('meetingList').textContent.includes('人工确认的上线计划')`));
    await js(`$('categoryFilter').value='c:产品评审';$('categoryFilter').dispatchEvent(new Event('change'));$('search').value='上线计划';$('search').dispatchEvent(new Event('input'))`);
    await has(`doc.name==='人工确认的上线计划' && $('meetingList').children.length===1`);
    await js(`document.querySelector('#quotes .time').click()`);await has(`!$('player').paused && $('player').currentTime>0`);
    await js(`$('player').pause();document.querySelector('.main-column').scrollTop=0`);
    native('capture',path.resolve('delivery/Meeting-Notes-v1.6-metadata.png'));
    await click('word');const exported=path.resolve(folder,'named.docx');native('saveWord',exported);
    await until(()=>fs.statSync(exported).size>0,'renamed DOCX');
    execFileSync('powershell.exe',['-NoProfile','-Command',`Add-Type -AssemblyName System.IO.Compression.FileSystem
$z=[IO.Compression.ZipFile]::OpenRead($env:QA_DOCX);try{$r=[IO.StreamReader]::new($z.GetEntry('word/document.xml').Open());$x=[xml]$r.ReadToEnd();if($x.DocumentElement.InnerText -notlike '*人工确认的上线计划*'){exit 1}}finally{$z.Dispose()}`],{env:{...process.env,QA_DOCX:exported},windowsHide:true});
    await click('homeTab');await has(`$('recentMeetings').textContent.includes('人工确认的上线计划')`);
    await click('settingsTab');await click('phoneTab');await has(`$('address')?.value`);
    const addr=new URL(await js(`$('address').value`));
    const ca=new X509Certificate(fs.readFileSync(path.join(data,'tls-'+addr.hostname,'Pairing-CA.cer'))).toString();
    let cookie='';
    const mobile=(route,b,range)=>new Promise((resolve,reject)=>{
      const request=https.request(new URL('/api/'+route,addr),{ca,method:b?'POST':'GET',headers:{Origin:addr.origin,Cookie:cookie,'Content-Type':'application/json',...(range?{Range:'bytes=0-43'}:{})}},res=>{
        const parts=[];res.on('data',c=>parts.push(c));res.on('end',()=>resolve({code:res.statusCode,body:Buffer.concat(parts),cookie:res.headers['set-cookie']?.[0]?.split(';')[0]}));
      });request.on('error',reject);request.end(b?JSON.stringify(b):undefined);
    });
    const code=await js(`api('code',{}).then(x=>x.code)`);const paired=await mobile('pair',{code,label:'合成手机'});assert.equal(paired.code,200);cookie=paired.cookie;
    const received=JSON.parse((await mobile('meeting/'+id)).body);
    assert.equal(received.name,'人工确认的上线计划');assert.equal(received.category,'产品评审');
    assert.equal((await mobile('metadata',{id,name:'覆盖'})).code,403);
    assert.equal((await mobile('media/'+id,null,true)).body.toString('ascii',0,4),'RIFF');
    const pin=await new Promise((ok,no)=>{const c=tls.connect({host:addr.hostname,port:Number(addr.port),ca},()=>{ok(createHash('sha256').update(new X509Certificate(c.getPeerCertificate().raw).publicKey.export({type:'spki',format:'der'})).digest('base64'));c.end();});c.on('error',no);});
    const profile=fs.mkdtempSync(path.join(data,'mobile-'));
    const edge=spawn(path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),['--headless=new','--user-data-dir='+profile,'--remote-debugging-port=0','--no-first-run','--no-proxy-server','--ignore-certificate-errors-spki-list='+pin,addr.origin],{windowsHide:true,stdio:'ignore'});
    let ws;
    try{
      const port=await until(()=>fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0],'Mobile browser port');
      const target=await until(async()=>(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.url.startsWith(addr.origin)),'Mobile browser tab');
      ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.onopen=r);
      let index=0;const callbacks=new Map();ws.onmessage=e=>{const m=JSON.parse(e.data);callbacks.get(m.id)?.(m.result);callbacks.delete(m.id);};
      const cmd=(method,params)=>new Promise(r=>{callbacks.set(++index,r);ws.send(JSON.stringify({id:index,method,params}));});
      const read=async expression=>(await cmd('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true})).result.value;
      await cmd('Emulation.setDeviceMetricsOverride',{width:402,height:874,deviceScaleFactor:1,mobile:true});
      await until(()=>read(`document.querySelector('#gate') && !document.querySelector('#gate').hidden`),'Mobile pair gate');
      const secondCode=await js(`api('code',{}).then(x=>x.code)`);
      await read(`document.querySelector('[name=code]').value=${JSON.stringify(secondCode)};document.querySelector('#pairForm').requestSubmit()`);
      await until(()=>read(`document.querySelector('#name').textContent==='人工确认的上线计划' && document.querySelector('#editMetadata').hidden && document.querySelector('#categoryText').textContent.includes('产品评审')`),'Read-only renamed mobile view');
      await read(`document.querySelector('#quotes .time').click()`);await until(()=>read(`!document.querySelector('audio').paused && document.querySelector('audio').currentTime>0`),'Mobile timestamp playback');
    }finally{ws?.close();edge.kill();}
    console.log('PASS temporary, unavailable/failing model, same-call title, concurrent human rename and retry, category filter, search, recent list, audio, native Word, paired read-only HTTPS client.');
  }finally{release?.();mock.closeAllConnections();await new Promise(r=>mock.close(r));}
}
async function verifyCalls(){
  const testPid=Number(process.argv[5]),signal=path.join(folder,'joined');
  const select=()=>js(`$('target').value=String(${testPid});$('target').dispatchEvent(new Event('change'));if($('target').value!==String(${testPid}))throw Error('Unexpected fixture')`);
  const join=()=>fs.writeFileSync(signal,'1');
  const leave=()=>fs.unlinkSync(signal);
  await has(`state.prompt?.pid===${testPid} && !$('callPrompt').hidden`);
  const first=await js(`state.prompt.id`);await click('settingsTab');await click('exitSettings');
  assert.equal(await js(`state.prompt.id`),first);
  native('capture',path.resolve('delivery/Meeting-Notes-v1.6-prompt.png'));
  await click('skipCall');await has(`!state.prompt`);await wait(6600);assert(await js(`!state.active && !state.prompt`));
  leave();await wait(9500);
  await click('startHome');await select();await click('armConsent');
  assert(await js(`$('record').disabled && !$('arm').disabled`));
  const req=async(data)=>js(`fetch('/api/start',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...state.targets.find(t=>t.pid===${testPid}),...${JSON.stringify(data)}})}).then(r=>r.status)`);
  assert.equal(await req({consent:false,manualConfirmed:true}),403);
  assert.equal(await req({consent:true,manualConfirmed:false}),409);
  await click('consent');assert.equal(await js(`$('record').disabled`),false);
  await click('record');await has(`state.active?.ready && state.active.app.toLowerCase()==='tencentmeeting'`);
  await wait(3100);await click('stop');await has(`!state.active && state.meetings.some(d=>d.name.includes('TencentMeeting'))`);
  let docs=JSON.parse(fs.readFileSync(path.join(data,'records.json'),'utf8'));
  assert(docs[0].duration>0 && docs[0].peaks[0]>0);console.log('PASS manually confirmed fixture capture',docs[0].duration,'s, peak',docs[0].peaks[0]);
  // The real Windows notification area hides the main window before the next entry.
  execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','tests/shell-v151.ps1',pid,'hide'],{windowsHide:true});
  join();await has(`state.prompt?.pid===${testPid} && state.prompt.id!==${JSON.stringify(first)}`);
  native('single');await click('promptConsent');await click('acceptCall');await has(`state.active?.ready && !state.prompt`);
  await wait(1800);leave();await has(`!state.active`);
  await wait(8000);await select();if(!await js(`$('armConsent').checked`))await click('armConsent');
  await click('arm');await has(`state.armed`);await wait(3500);assert(await js(`!state.active && !state.prompt`));
  join();await has(`state.active?.ready && !state.armed && !state.prompt`);
  await wait(1600);leave();await has(`!state.active`);docs=JSON.parse(fs.readFileSync(path.join(data,'records.json'),'utf8'));
  assert.equal(docs.length,3);assert(docs.every(d=>d.peaks[0]>0));
  console.log('PASS startup-in-call, one prompt across views, skip, reentry from tray, confirmed prompt recording, automatic waiting, three distinct saved WAVs.');
}
try{
  await until(()=>js(`state?.host && document.body.dataset.view==='home'`),'Host home');
  if(mode==='calls'){await verifyCalls();}else if(mode==='metadata'){await verifyMetadata();}else{
  await click('startHome');await click('detect');
  await until(()=>js(`state.targets.some(t=>t.app.toLowerCase()==='wemeetapp'&&!t.inCall)`),'Unverified Tencent client');
  await js(`$('target').value=String(state.targets.find(t=>t.app.toLowerCase()==='wemeetapp'&&!t.inCall).pid);$('target').dispatchEvent(new Event('change'));`);
  await click('armConsent');
  const capture=()=>js(`({consent:$('consent').checked,next:$('armConsent').checked,manualDisabled:$('record').disabled,waitDisabled:$('arm').disabled,armed:state.armed,recording:!!state.active,manualHint:document.querySelector('#recordReason')?.textContent})`);
  const before=await capture();await click('consent');const after=await capture();
  assert(!before.consent && after.consent && before.next && after.next);
  assert(before.manualDisabled && after.manualDisabled===(mode==='baseline') && !after.recording && !after.armed);
  console.log(mode,JSON.stringify({before,after}));
  if(mode==='fixed'){
    assert(before.manualHint.includes('本场') && after.manualHint.includes('会中控件'));
    await js(`$('armConsent').closest('details').open=true`);
    native('capture',path.resolve('delivery/Meeting-Notes-v1.6-recording.png'));
  }
  }
}finally{socket.close();native('close');}
