import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {spawn,execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {launch} from '../server.mjs';
const dir=fs.mkdtempSync(path.join(process.cwd(),'.qa-desktop-')),app=await launch({dir,port:0});
const edge=spawn(path.join(process.env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe'),['--user-data-dir='+app.profile,'--no-first-run','--disable-sync','--remote-debugging-port=0','--app='+app.url],{stdio:'ignore'});
let socket;
async function until(f,ms=12000){const end=Date.now()+ms;let last;while(Date.now()<end){try{const v=await f();if(v)return v;}catch(e){last=e;}await wait(150);}throw last||Error('Timed out');}
try{
  const port=await until(()=>fs.readFileSync(path.join(app.profile,'DevToolsActivePort'),'utf8').split('\n')[0]);
  const target=await until(async()=>(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>t.url.startsWith(app.host)));
  socket=new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r,j)=>{socket.onopen=r;socket.onerror=j;});
  let id=0;const tasks=new Map();
  socket.onmessage=e=>{const x=JSON.parse(e.data);if(tasks.has(x.id)){tasks.get(x.id)(x);tasks.delete(x.id);}};
  const cdp=(method,params={})=>new Promise(r=>{tasks.set(++id,r);socket.send(JSON.stringify({id,method,params}));});
  const evalPage=async expression=>(await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})).result?.result?.value;
  await until(()=>evalPage(`!document.querySelector('#workspace').hidden`));
  await evalPage(`document.querySelector('#recordTab').click();document.querySelector('#demo').click()`);
  await until(()=>evalPage(`document.querySelector('#liveText').textContent.includes('录音中')`));
  await evalPage(`document.querySelector('#mini').click()`);
  const native=action=>execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','tests/check-bar.ps1',dir,action],{windowsHide:true,encoding:'utf8',timeout:6000}).trim();
  assert.equal(await until(()=>native('bar')==='BAR'),true);
  assert.equal(native('tray'),'TRAY');
  await until(()=>evalPage(`document.querySelector('#name').textContent==='模拟会议录音'`),30000);
  assert.equal(await until(()=>native('restored')==='MAIN'),true);
  console.log('PASS dedicated Edge main -> Windows Forms bar -> NotifyIcon tray -> restored main after capture');
  await cdp('Page.close');
}finally{socket?.close();await app.close();edge.kill();}
