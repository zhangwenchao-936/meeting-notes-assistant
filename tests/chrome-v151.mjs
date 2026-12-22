import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';

const [dir, pid] = process.argv.slice(2);
const data = path.resolve(dir, '.private');
async function until(check, label) {
  for (let i=0;i<100;i++) {
    try { const value=await check(); if(value)return value; } catch {}
    await wait(120);
  }
  throw Error(label);
}
const port=await until(()=>fs.readFileSync(path.join(data,'desktop-webview/EBWebView/DevToolsActivePort'),'utf8').split('\n')[0],'WebView2 port unavailable');
const page=await until(async()=>(await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t=>/^http:\/\/127\.0\.0\.1:/.test(t.url)),'Page unavailable');
const socket=new WebSocket(page.webSocketDebuggerUrl);
await new Promise(resolve=>{socket.onopen=resolve;});
let sequence=0;
const pending=new Map();
socket.onmessage=e=>{const m=JSON.parse(e.data);pending.get(m.id)?.(m);pending.delete(m.id);};
function send(method,params){
  const id=++sequence;
  return new Promise(resolve=>{pending.set(id,resolve);socket.send(JSON.stringify({id,method,params}));});
}
const js=async expression=>(await send('Runtime.evaluate',{expression,returnByValue:true})).result.result.value;
const native=(script,...args)=>execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File','tests/'+script+'.ps1',pid,...args],{windowsHide:true,encoding:'utf8'}).trim();
try{
  await until(()=>js(`document.body.dataset.view==='home' && !document.querySelector('#workspace').hidden`),'Home unavailable');
  await js(`document.querySelector('#settingsTab').click();document.querySelector('#homeTab').focus()`);
  assert(await js(`document.body.dataset.view==='settings' && document.activeElement.id==='homeTab'`));
  await send('Input.dispatchKeyEvent',{type:'keyDown',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Enter',code:'Enter',windowsVirtualKeyCode:13});
  await until(()=>js(`document.body.dataset.view==='home'`),'Keyboard home failed');
  await js(`document.querySelector('#startHome').click();document.querySelector('#demo').click()`);
  await until(()=>js(`document.querySelector('#liveText').textContent.includes('录音中')`),'Recording unavailable');
  const handle=native('window-v13','会记 · 会议纪要','single');
  await js(`document.querySelector('#mini').click()`);
  native('shell-v151','collapseMini');
  await wait(250);
  execFileSync(path.resolve(dir,'Meeting-Notes-Win11-x64-v1.5.1.exe'),[],{timeout:5000});
  await until(()=>native('window-v13','会记 · 会议纪要','single')===handle,'Reopening the EXE did not restore the main window');
  assert.equal(native('window-v13','会记 · 会议纪要','single'),handle);
  assert(await js(`document.querySelector('#liveText').textContent.includes('录音中')`));
  native('window-v13','会记 · 会议纪要','close');
  await until(()=>!fs.existsSync(path.join(data,'server.lock')),'Backend did not exit');
  const [doc]=JSON.parse(fs.readFileSync(path.join(data,'records.json'),'utf8'));
  const wav=fs.readFileSync(path.join(data,doc.id+'.wav'));
  assert.equal(wav.toString('ascii',0,4),'RIFF');
  assert.equal(wav.readUInt32LE(4)+8,wav.length);
  assert(doc.duration>0 && doc.duration<17 && doc.peaks.some(n=>n>0));
  console.log('PASS keyboard home, mini, tray, reopen EXE, original HWND, active close. Saved',doc.duration.toFixed(2),'s,',wav.length,'bytes;',doc.stopReason);
}finally{socket.close();}
