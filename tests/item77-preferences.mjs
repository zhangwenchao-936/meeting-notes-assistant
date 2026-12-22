import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {launch} from '../server.mjs';

const root=process.cwd();
const target={pid:process.pid,birth:'item77-test',app:'TestMeeting',inCall:false,callWindow:'1',lobbies:[],windows:['1']};
let targets=[target];
const inspectCall=async()=>({stdout:JSON.stringify(targets)});

async function session(dir,desktopSession='a'.repeat(64)){
  const app=await launch({dir,port:0,desktopSession,inspectCall});
  const origin=new URL(app.url).origin;
  const cookie=`host=${desktopSession}`;
  const req=(route,body)=>fetch(origin+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const api=async(route,body)=>{const response=await req(route,body),value=await response.json();return {response,value};};
  return {app,req,api};
}

const dir=fs.mkdtempSync(path.join(root,'.qa-item77-preferences-'));
try {
  const first=await session(dir);
  try {
    let state=(await first.api('state')).value;
    assert.equal(state.detect,true,'new desktop profile enables detection');
    assert.equal(state.preferences.mic,true);
    assert.equal(state.preferences.computerSound,true);

    await new Promise(resolve=>setTimeout(resolve,3500));
    state=(await first.api('state')).value;
    assert.equal(state.targets.length,1);
    assert.equal(state.targets[0].pid,process.pid);
    assert.equal(state.preferences.target.pid,process.pid,'unique target is selected automatically');

    targets=[target,{...target,pid:process.ppid,birth:'second',app:'SecondMeeting'}];
    await new Promise(resolve=>setTimeout(resolve,3500));
    state=(await first.api('state')).value;
    assert.equal(state.targets.length,2);
    assert.equal(state.preferences.target,null,'multiple targets keep selection empty');

    const manual={...target,mic:false,computerSound:true,manualConfirmed:true};
    assert.equal((await first.api('start',{...manual,birth:'stale'})).response.status,409);
    assert.equal((await first.api('start',manual)).response.status,200,'manual start needs no consent checkbox');
    assert.equal((await first.api('state')).value.active.mic,false);
    await first.api('stop',{});
    for(let i=0;i<50 && (await first.api('state')).value.active;i++)await new Promise(resolve=>setTimeout(resolve,100));

    const saved=await first.api('settings',{mic:false,computerSound:false,autoRecord:false});
    assert.equal(saved.value.preferences.mic,false);
    assert.equal(saved.value.preferences.computerSound,false);

    const denied=await first.api('start',{demo:true,consent:false});
    assert.equal(denied.response.status,403,'consent=false remains rejected');
    const allowed=await first.api('start',{demo:true,consent:true});
    assert.equal(allowed.response.status,200,'consent=true permits the current recording');
    await first.api('stop',{});
    for(let i=0;i<50 && (await first.api('state')).value.active;i++)await new Promise(resolve=>setTimeout(resolve,100));
    await first.api('detect',{enabled:false});
  } finally {
    await first.app.close();
  }

  const reopened=await session(dir,'b'.repeat(64));
  try {
    const state=(await reopened.api('state')).value;
    assert.equal(state.detect,false,'detection preference survives restart');
    assert.equal(state.preferences.mic,false,'microphone preference survives restart');
    assert.equal(state.preferences.computerSound,false,'computer sound preference survives restart');
    assert.equal(state.preferences.autoRecord,false,'manual mode survives restart');
  } finally {
    await reopened.app.close();
  }

  const legacy=fs.mkdtempSync(path.join(root,'.qa-item77-legacy-'));
  fs.writeFileSync(path.join(legacy,'settings.json'),JSON.stringify({}));
  const old=await session(legacy,'c'.repeat(64));
  try {
    const state=(await old.api('state')).value;
    assert.equal(state.detect,true);
    assert.equal(state.preferences.mic,true);
    assert.equal(state.preferences.computerSound,true);
    assert.equal(state.preferences.autoRecord,true);
  } finally {
    await old.app.close();
  }
  console.log(JSON.stringify({newDefaults:true,legacyDefaults:true,uniqueTarget:true,multipleTargetsEmpty:true,persistedAfterRestart:true,manualWithoutCheckbox:true,demoConsentFalseStatus:403},null,2));
} finally {
  targets=[target];
}
