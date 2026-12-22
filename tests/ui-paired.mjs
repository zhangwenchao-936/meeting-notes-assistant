import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import tls from 'node:tls';
import {createHash,X509Certificate} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {ips} from '../server.mjs';

const root=process.cwd(),pkg=path.resolve(process.argv[2]),data=path.resolve(process.argv[3]),ip=ips()[0];
const server=spawn('cmd.exe',['/d','/c','Start-Phone.cmd'],{cwd:pkg,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,MINUTES_NO_OPEN:'1',MINUTES_DATA:data,MINUTES_PORT:'0'}});
server.stdin.write(ip+'\n');
let edge,socket;
async function until(fn){const until=Date.now()+15000;while(Date.now()<until){const r=await fn();if(r)return r;await wait(100);}throw Error('Timed out');}
try{
  const endpoints=await new Promise((resolve,reject)=>{
    let out='';const timeout=setTimeout(()=>reject(Error('启动失败')),15000);
    server.stdout.on('data',b=>{out+=b;const local=out.match(/Windows: (\S+)\r?\n/),remote=out.match(/Safari: (\S+)\r?\n/);if(local&&remote){clearTimeout(timeout);resolve([new URL(local[1]),new URL(remote[1])]);}});
  });
  const [host,mobile]=endpoints;
  const login=await fetch(host.origin+'/api/login',{method:'POST',headers:{Origin:host.origin,'Content-Type':'application/json'},body:JSON.stringify({token:host.hash.slice(1)})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const {code}=await (await fetch(host.origin+'/api/code',{method:'POST',headers:{Origin:host.origin,Cookie:cookie,'Content-Type':'application/json'},body:'{}'})).json();
  const ca=new X509Certificate(fs.readFileSync(path.join(data,'tls-'+ip,'Pairing-CA.cer'))).toString();
  const pin=await new Promise((ok,no)=>{
    const conn=tls.connect({host:ip,port:Number(mobile.port),ca},()=>{
      const cert=new X509Certificate(conn.getPeerCertificate().raw);
      ok(createHash('sha256').update(cert.publicKey.export({type:'spki',format:'der'})).digest('base64'));conn.end();
    });conn.on('error',no);
  });
  const profile=fs.mkdtempSync(path.join(data,'qa-phone-'));
  edge=spawn(path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),['--headless=new','--no-first-run','--disable-sync','--user-data-dir='+profile,'--ignore-certificate-errors-spki-list='+pin,'--remote-debugging-port=0',mobile.origin],{stdio:'ignore',windowsHide:true});
  const port=await until(()=>{try{return fs.readFileSync(path.join(profile,'DevToolsActivePort'),'utf8').split('\n')[0]}catch{return false}});
  const target=await until(async()=>(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.type==='page'));
  socket=new WebSocket(target.webSocketDebuggerUrl);await new Promise((ok,no)=>{socket.onopen=ok;socket.onerror=no});
  let serial=0;const pending=new Map();socket.onmessage=e=>{const x=JSON.parse(e.data);if(pending.has(x.id)){pending.get(x.id)(x);pending.delete(x.id)}};
  const cmd=(method,params={})=>new Promise((ok,no)=>{pending.set(++serial,x=>x.error?no(Error(x.error.message)):ok(x.result));socket.send(JSON.stringify({id:serial,method,params}));});
  const js=async expression=>(await cmd('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})).result.value;
  await cmd('Emulation.setDeviceMetricsOverride',{width:402,height:874,deviceScaleFactor:1,mobile:true});
  await cmd('Emulation.setTouchEmulationEnabled',{enabled:true});
  await until(()=>js(`document.querySelector('#pairForm') && !document.querySelector('#gate').hidden`));
  await js(`document.querySelector('input[name=label]').value='试用手机';document.querySelector('input[name=code]').value=${JSON.stringify(code)};document.querySelector('#pairForm').requestSubmit()`);
  await until(()=>js(`document.querySelector('#name').textContent==='模拟会议录音' && document.querySelector('#connection').textContent.includes('已配对')`));
  assert(await js(`document.querySelector('#recordTab').hidden && !document.querySelector('#actions button:not(.time)')`));
  await cmd('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await cmd('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  assert(await js(`document.activeElement.matches(':focus-visible') && getComputedStyle(document.activeElement).outlineStyle==='solid'`));
  await js('document.activeElement.blur();window.scrollTo(0,0)');
  const capture=async name=>fs.writeFileSync(path.join(root,'delivery',name),Buffer.from((await cmd('Page.captureScreenshot',{format:'png'})).data,'base64'));
  await capture('Meeting-Notes-v1.1-mobile.png');
  await js(`document.querySelector('.document-links a[href="#playback"]').click()`);
  await capture('Meeting-Notes-v1.1-playback.png');
  console.log('PASS paired HTTPS read-only mobile view, visible keyboard focus and screenshots');
}finally{
  socket?.close();edge?.kill();
  const lock=path.join(data,'server.lock');if(fs.existsSync(lock))process.kill(Number(fs.readFileSync(lock)));
  server.stdin.end('\n');server.kill();
}
