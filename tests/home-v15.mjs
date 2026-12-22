import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync,spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';
import {createRequire} from 'node:module';
import {X509Certificate,createHash} from 'node:crypto';
import tls from 'node:tls';
const root=process.cwd(),dir=path.resolve(process.argv[2]),pid=process.argv[3];
const require=createRequire(path.join(root,'.toolchain/qr-check/package.json'));
const {PNG}=require('pngjs'),decode=require('jsqr');
const out=name=>path.join(root,'delivery','Meeting-Notes-v1.5-'+name+'.png');
const native=(title,command,value='')=>execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','tests/window-v13.ps1',pid,'会记 · '+title,command,value],{windowsHide:true,encoding:'utf8'}).trim();
async function until(fn,label,ms=15000){const end=Date.now()+ms;while(Date.now()<end){try{const x=await fn();if(x)return x;}catch{}await sleep(120);}throw Error('Timed out: '+label);}
const portAt=filename=>until(()=>fs.readFileSync(filename,'utf8').split('\n')[0],'browser port');
const port=await portAt(path.join(dir,'.private/desktop-webview/EBWebView/DevToolsActivePort'));
const sockets=[],clients=[];
async function page(port,match){
  const target=await until(async()=>(await(await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==='page' && match(t.url)),'page');
  const ws=new WebSocket(target.webSocketDebuggerUrl);sockets.push(ws);
  await new Promise((r,j)=>{ws.onopen=r;ws.onerror=j;});
  let id=0;const pending=new Map();
  ws.onmessage=e=>{const x=JSON.parse(e.data);pending.get(x.id)?.(x);pending.delete(x.id);};
  const cmd=(method,params={})=>new Promise((r,j)=>{pending.set(++id,x=>x.error?j(Error(x.error.message)):r(x.result));ws.send(JSON.stringify({id,method,params}));});
  const js=async expression=>{const x=await cmd('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true,userGesture:true});if(x.exceptionDetails)throw Error('Page evaluation failed');return x.result.value;};
  return {cmd,js,click:s=>js(`document.querySelector(${JSON.stringify(s)}).click()`),wait:(e,label,ms)=>until(()=>js(e),label,ms)};
}
const main=await page(port,u=>/^http:\/\/127\.0\.0\.1:\d+\//.test(u));
async function importFile(tool,selector,file){
  const {root}=await tool.cmd('DOM.getDocument');const {nodeId}=await tool.cmd('DOM.querySelector',{nodeId:root.nodeId,selector});
  await tool.cmd('DOM.setFileInputFiles',{nodeId,files:[path.resolve(file)]});
}
async function checkUpgrade(){
  await main.wait(`document.body.dataset.view==='home' && document.querySelector('#recentMeetings button')`,'upgrade home');
  await main.click('#recentMeetings button');
  await main.wait(`document.querySelector('#actions').textContent.includes('张工（已核对）')`,'saved correction');
  await main.click('#actions .time');
  await main.wait(`!document.querySelector('#player').paused && document.querySelector('#player').currentTime>=8.9`,'legacy audio playback');
  await main.click('#settingsTab');
  await main.wait(`document.querySelector('#asrConfig [name=model]')?.value==='local-test-model'`,'existing model');
  assert(await main.js(`document.querySelector('#asrConfig [name=key]').value==='' && document.querySelector('#asrConfig [name=key]').placeholder.includes('已保存')`));
  await main.click('#exitSettings');
  assert(await main.js(`document.body.dataset.view==='minutes' && document.querySelector('#name').textContent==='模拟会议录音'`));
  console.log('PASS prior corrected owner, timestamp playback, saved model, masked key and return to prior minutes.');
}
try{
  if(process.argv[4]==='upgrade'){
    await checkUpgrade();
  }else{
  await main.wait(`document.querySelector('#name').textContent!=='会议纪要'`,'main ready');
  const original=await main.js(`document.querySelector('#name').textContent`);
  const handle=native('会议纪要','single');
  assert(await main.js(`document.body.dataset.view==='home' && !document.querySelector('#homeView').hidden`));
  native('会议纪要','capture',out('home'));
  await main.click('#startHome');
  assert(await main.js(`document.body.dataset.view==='tools' && document.querySelector('#demo').offsetWidth>0`));
  await main.click('#homeTab');
  await main.click('#recentMeetings button');
  const saved=await main.js(`document.querySelector('.main-column').scrollTop=240;document.querySelector('.main-column').scrollTop`);
  assert(saved>0);
  await main.click('#recordTab');
  const tool=main;
  await tool.wait(`!!document.querySelector('.utility-page .columns')`,'recording tools');
  await main.click('#recordTab');await sleep(150);
  assert.equal(native('会议纪要','single'),handle);
  await main.click('#settingsTab');await main.wait(`!!document.querySelector('#asrConfig')`,'settings');
  native('会议纪要','capture',out('settings'));
  await main.click('#exitSettings');
  await main.click('#minutesTab');
  assert.equal(await main.js(`document.querySelector('.main-column').scrollTop`),saved);
  await main.click('#recordTab');
  await tool.click('#demo');
  await tool.wait(`document.querySelector('#liveText').textContent.includes('录音中')`,'Rust recording');
  await main.click('#minutesTab');
  await main.click('#pause');
  await main.wait(`document.querySelector('#pause').textContent==='继续'`,'paused in minutes');
  await main.click('#settingsTab');await main.click('#phoneTab');
  const phone=main;
  await main.click('#pause');
  await main.wait(`document.querySelector('#pause').textContent==='暂停'`,'resumed in phone');
  await phone.wait(`!!document.querySelector('#address')?.value`,'HTTPS listener and QR');
  assert.equal(await phone.js(`document.querySelector('#code').textContent`),'');
  assert.equal(native('会议纪要','single'),handle);
  await sleep(8700);
  await main.click('#stop');
  await main.wait(`document.querySelector('#live').hidden`,'stop from phone');
  const qrCapture=path.join(dir,'pairing.png');
  native('会议纪要','capture',qrCapture);
  const png=PNG.sync.read(fs.readFileSync(qrCapture)),qr=decode(new Uint8ClampedArray(png.data),png.width,png.height);
  assert(qr,'native screenshot did not decode');
  const manual=await phone.js(`document.querySelector('#address').value`);
  assert.equal(qr.data,manual);const url=new URL(manual);assert.equal(url.protocol,'https:');assert(!url.search && !url.hash);
  await phone.click('#copyAddress');
  await until(()=>execFileSync('powershell.exe',['-NoProfile','-Command','Get-Clipboard -Raw'],{encoding:'utf8',windowsHide:true}).trim()===manual,'copied link');
  await main.wait(`document.querySelector('#meetingList').textContent.includes('模拟会议录音')`,'meeting auto-saved',45000);
  assert.equal(await main.js(`document.querySelector('#name').textContent`),original);
  await main.click('#minutesTab');
  await main.js(`[...document.querySelectorAll('#meetingList button')].find(b=>b.textContent.includes('模拟会议录音')).click()`);
  await main.wait(`document.querySelector('#name').textContent==='模拟会议录音'`,'captured meeting selected');
  await main.click('#word');
  const exported=path.join(dir,'recorded.docx');
  native('会议纪要','saveWord',exported);
  await until(()=>fs.statSync(exported).size>0,'Word saved');
  execFileSync('powershell.exe',['-NoProfile','-Command',`Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[IO.Compression.ZipFile]::OpenRead($env:QA_DOCX)
try{$reader=[IO.StreamReader]::new($zip.GetEntry('word/document.xml').Open());$xml=[xml]$reader.ReadToEnd();$reader.Close();$text=$xml.DocumentElement.InnerText;if($text -notlike '*模拟会议录音*' -or $text -notlike '*下周一上线*' -or !$xml.GetElementsByTagName('w:t').Count){exit 1}}finally{$zip.Dispose()}`],{env:{...process.env,QA_DOCX:exported},windowsHide:true});
  console.log('PASS native Word export contains editable text and recording title:',fs.statSync(exported).size,'bytes');
  await main.js(`[...document.querySelectorAll('#meetingList button')].find(b=>b.textContent.includes(${JSON.stringify(original)})).click()`);
  await main.wait(`document.querySelector('#name').textContent===${JSON.stringify(original)}`,'original meeting restored');
  await main.js(`document.querySelector('.main-column').scrollTop=${saved}`);
  await main.click('#homeTab');await main.click('#importHome');
  await tool.wait(`!!document.querySelector('.utility-page #upload')`,'reopened tools');
  await importFile(tool,'#upload [name=media]','sample/meeting.wav');
  await importFile(tool,'#upload [name=sub]','sample/transcript.json');
  await tool.js(`document.querySelector('#upload [name=name]').value='窗口导入合成会议';document.querySelector('#upload [name=consent]').checked=true;document.querySelector('#upload').requestSubmit()`);
  await main.wait(`document.querySelector('#meetingList').textContent.includes('窗口导入合成会议')`,'import visible in main');
  assert.equal(await main.js(`document.querySelector('#name').textContent`),original);
  await main.click('#minutesTab');
  assert.equal(native('会议纪要','single'),handle);
  assert.equal(await main.js(`document.querySelector('.main-column').scrollTop`),saved);
  await main.js(`document.querySelector('.main-column').scrollTop=0`);
  await main.click('#settingsTab');await main.click('#phoneTab');
  const ca=new X509Certificate(fs.readFileSync(path.join(dir,'.private','tls-'+url.hostname,'Pairing-CA.cer'))).toString();
  const pin=await new Promise((r,j)=>{const s=tls.connect({host:url.hostname,port:+url.port,ca},()=>{r(createHash('sha256').update(new X509Certificate(s.getPeerCertificate().raw).publicKey.export({type:'spki',format:'der'})).digest('base64'));s.end();});s.on('error',j);});
  const getCode=async()=>{
    await phone.js(`document.querySelector('#code').textContent='';document.querySelector('#pairCode').click()`);
    return phone.wait(`document.querySelector('#code').textContent`,'short-lived code');
  };
  async function pairAt(address,label){
    const profile=fs.mkdtempSync(path.join(dir,'mobile-'));
    const edge=spawn(path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),['--headless=new','--no-first-run','--disable-sync','--no-proxy-server','--user-data-dir='+profile,'--ignore-certificate-errors-spki-list='+pin,'--remote-debugging-port=0',address],{windowsHide:true,stdio:'ignore'});
    clients.push(edge);const mobile=await page(await portAt(path.join(profile,'DevToolsActivePort')),u=>u.startsWith(address));
    await mobile.cmd('Emulation.setDeviceMetricsOverride',{width:402,height:874,deviceScaleFactor:1,mobile:true});
    await mobile.wait(`!document.querySelector('#gate')?.hidden && document.querySelector('#gateHint')?.textContent`,'phone gate');
    const code=await getCode();
    await mobile.js(`document.querySelector('[name=label]').value=${JSON.stringify(label)};document.querySelector('[name=code]').value=${JSON.stringify(code)};document.querySelector('#pairForm').requestSubmit()`);
    await mobile.wait(`document.querySelector('#connection').textContent.includes('已配对')`,'paired browser');
    assert.equal(await mobile.js(`document.querySelector('#recordTab').hidden`),true);
    for(const [route,method] of [['providers','GET'],['providers','POST'],['mark','POST'],['start','POST']]){
      assert.equal(await mobile.js(`fetch('/api/'+${JSON.stringify(route)},{method:${JSON.stringify(method)}}).then(r=>r.status)`),403);
    }
    await mobile.click('#actions .time');
    const playback=await mobile.wait(`!document.querySelector('audio').paused && document.querySelector('audio').currentTime>8.9 && document.querySelector('audio').currentTime`,'timestamp playback');
    return {mobile,playback};
  }
  const scanned=await pairAt(qr.data,'扫码试用设备'),typed=await pairAt(manual,'手输试用设备');
  await phone.wait(`document.querySelector('#devices').textContent.includes('扫码试用设备')`,'device registered');
  await phone.js(`[...document.querySelectorAll('#devices .row')].find(r=>r.textContent.includes('扫码试用设备')).querySelector('button').click()`);
  await scanned.mobile.wait(`!document.querySelector('#gate').hidden`,'revoked browser');
  assert(await typed.mobile.js(`document.querySelector('#connection').textContent.includes('已配对')`));
  await main.click('#modelsTab');
  await main.js(`const f=document.querySelector('#asrConfig');f.elements.base.value='http://127.0.0.1:39783/v1';f.elements.model.value='local-test-model';f.elements.key.value=crypto.randomUUID();f.requestSubmit()`);
  await main.wait(`document.querySelector('#asrConfig [name=model]').value==='local-test-model' && document.querySelector('#asrConfig [name=key]').placeholder.includes('已保存')`,'host saves settings');
  assert(await main.js(`(async()=>{const v=await api('providers');return v.asr.hasKey && !('key' in v.asr)})()`));
  console.log('PASS one visible HWND',handle,'across views; minutes scroll restored:',saved,'CSS px; pause/resume/stop across views; capture and import indexed.');
  console.log('PASS screenshot QR decoded; clipboard matches; CA and SAN verified; two isolated paired clients; revocation; playback seconds:',scanned.playback,typed.playback);
  }
}finally{
  sockets.forEach(s=>s.close());clients.forEach(c=>c.kill());
  native('会议纪要','close');
}
