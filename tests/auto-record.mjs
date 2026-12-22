import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {launch} from '../server.mjs';

const dir=fs.mkdtempSync(path.resolve('.qa-auto-'));
fs.writeFileSync(path.join(dir,'settings.json'),JSON.stringify({mic:false}));
const client={pid:process.pid,birth:'test',app:'TencentMeeting',inCall:false};
let windows=[],scans=0;
const desktopSession='f'.repeat(64);
const app=await launch({dir,desktopSession,port:0,inspectCall:async()=>{
  scans++;
  return JSON.stringify(windows);
}});
async function api(route='state',data){
  const r=await fetch(app.host+'/api/'+route,{method:data?'POST':'GET',
    headers:{Cookie:`host=${desktopSession}`,Origin:app.host,'Content-Type':'application/json'},
    body:JSON.stringify(data)});
  const result=await r.json();
  assert.equal(r.status,200,JSON.stringify(result));
  return result;
}
async function until(check,label){
  for(let i=0;i<90;i++){
    const s=await api();
    if(check(s))return s;
    await wait(100);
  }
  throw Error(label);
}
async function scan(targets){
  const before=scans;
  windows=targets;
  return until(s=>scans>before && s.scanFresh,'scan timeout');
}
try{
  assert.equal((await scan([{...client,app:'Feishu'}])).active,null);
  assert.equal((await scan([client,{...client,pid:process.ppid}])).active,null);
  await api('settings',{computerSound:false});
  assert.equal((await scan([client])).active,null);
  await api('settings',{computerSound:true});
  const started=await until(s=>s.active?.ready,'did not start at client open');
  assert.equal(started.active.mic,false);
  assert.equal(started.active.computerSound,true);
  const joined={...client,inCall:true};
  assert.equal((await scan([joined])).active.started,started.active.started);
  await api('stop',{});
  await until(s=>!s.active,'manual stop');
  assert.equal((await scan([joined])).active,null,'same meeting restarted');
  assert.equal((await scan([client])).active,null,'lobby restarted');
  await scan([joined]);
  await until(s=>s.active?.ready,'next call did not start');
  await wait(500);
  await scan([client]);
  await until(s=>!s.active,'did not stop on leave');
  assert.equal((await scan([client])).active,null);
  await api('settings',{autoRecord:false});
  assert.equal((await scan([joined])).active,null);
  console.log('PASS chat ignored, multiple clients, audio selection, auto open, join, stop, rejoin, leave, manual mode');
} finally {
  await app.close();
}
