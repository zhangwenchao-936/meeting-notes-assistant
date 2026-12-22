import fs from 'node:fs';
import path from 'node:path';
import https from 'node:https';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {setTimeout as wait} from 'node:timers/promises';
import {ips} from '../server.mjs';
const root=process.cwd(),dir=fs.mkdtempSync(path.join(root,'.qa-'));
const child=spawn('cmd.exe',['/d','/c','Start.cmd'],{windowsHide:true,env:{...process.env,MINUTES_NO_OPEN:'1',MINUTES_TEST_PIPE:'1',MINUTES_LAN:ips()[0],MINUTES_PORT:'0',MINUTES_DATA:dir},stdio:['pipe','pipe','pipe']});
try{
  const output=await new Promise((ok,no)=>{
    let text='';const timeout=setTimeout(()=>no(Error('Startup timeout: '+text.replace(/#\S+/g,'#***'))),16000);
    child.stdout.on('data',b=>{text+=b;if(text.match(/Safari: https:\/\/[\d.:]+/)){clearTimeout(timeout);ok(text);}});
    child.once('exit',c=>{clearTimeout(timeout);no(Error('Startup exit '+c));});
    child.stderr.on('data',b=>process.stderr.write(b));
  });
  const url=new URL(output.match(/Windows: (\S+)/)[1]),lan=new URL(output.match(/Safari: (\S+)/)[1]);
  let cookie='';
  const req=(route,data,extra={})=>fetch(url.origin+'/api/'+route,{method:data===undefined?'GET':'POST',headers:{Origin:url.origin,Cookie:cookie,'Content-Type':'application/json',...extra},body:data===undefined?undefined:JSON.stringify(data)});
  const api=async(route,b)=>{const r=await req(route,b),o=await r.json();assert(r.ok,route+': '+JSON.stringify(o));return o;};
  assert.equal((await req('media/sample')).status,401);
  const login=await req('login',{token:url.hash.slice(1)});cookie=login.headers.get('set-cookie').split(';')[0];
  const ca=fs.readFileSync(path.join(dir,'tls-'+lan.hostname,'Pairing-CA.cer'));
  const pem='-----BEGIN CERTIFICATE-----\n'+ca.toString('base64')+'\n-----END CERTIFICATE-----';
  const phone=(route,data,token='')=>new Promise((ok,no)=>{
    const r=https.request(lan.origin+'/api/'+route,{ca:pem,method:data?'POST':'GET',headers:{Origin:lan.origin,Cookie:token,'Content-Type':'application/json'}},res=>{
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>ok({status:res.statusCode,headers:res.headers,text:Buffer.concat(chunks).toString()}));
    });r.on('error',no);r.end(data?JSON.stringify(data):undefined);
  });
  assert.equal((await phone('media/sample')).status,401);
  const {code}=await api('code',{}),pair=await phone('pair',{code,label:'模拟 Safari'});
  assert.equal(pair.status,200);const token=pair.headers['set-cookie'][0].split(';')[0];
  assert.equal((await phone('pair',{code})).status,403);
  assert.equal((await phone('stop',{},token)).status,403);
  await api('start',{demo:true,consent:true});
  let s,active=false;const peaks=[0,0];
  for(let i=0;i<70;i++){
    await wait(400);s=await api('state');
    if(s.active?.ready){if(!active){assert.equal((await phone('mark',{},token)).status,403);await api('mark',{});}active=true;s.active.levels.forEach((p,k)=>peaks[k]=Math.max(p,peaks[k]));}
    if(!s.active)break;
  }
  assert(active,'no READY: '+s.notice);assert(!s.active,'no automatic stop');assert(peaks.every(x=>x>0),JSON.stringify(peaks));
  const id=s.meetings[0].id;assert.notEqual(id,'sample');
  const meeting=await api('meeting/'+id);assert.equal(meeting.segments.length,4);assert.equal(meeting.marks.length,1);
  const index=meeting.items.findIndex(x=>x.kind==='行动项'),item=meeting.items[index];
  assert.equal(meeting.items.at(-1).date,'待确认');
  await api('edit',{id,index,original:JSON.stringify(item),text:'发送测试报告',owner:'已核实的张工',date:'待确认'});
  await api('subtitles',{id,consent:true,text:JSON.stringify(meeting.segments)});
  const persisted=JSON.parse((await phone('meeting/'+id,undefined,token)).text);
  assert(persisted.items.some(x=>x.owner==='已核实的张工'));
  const range=await req('media/'+id,undefined,{Range:'bytes=44-1043'});assert.equal(range.status,206);
  const wav=Buffer.from(await (await req('media/'+id)).arrayBuffer());
  const signal=meeting.segments.map(({start,end})=>{
    let sum=0,n=0;for(let k=Math.ceil(start*44100);k<Math.min((wav.length-44)/2,Math.floor(end*44100));k++){const val=wav.readInt16LE(44+k*2);sum+=val*val;n++}return Math.sqrt(sum/n);
  });assert(signal.every(x=>x>40),JSON.stringify(signal));
  fs.mkdirSync('delivery',{recursive:true});const w=await req('word/'+id+'?transcript=1');assert.equal(w.status,200);fs.writeFileSync('delivery/示例会议纪要.docx',Buffer.from(await w.arrayBuffer()));
  assert.equal((await req('asr',{id,consent:true})).status,409);assert.equal((await req('cloud',{consent:true,minute:'a'.repeat(24)})).status,409);
  await api('revoke',{id:(await api('state')).devices[0].id});assert.equal((await phone('meeting/'+id,undefined,token)).status,401);
  await api('start',{demo:true,consent:true});await wait(2200);await api('pause',{paused:true});await wait(600);await api('pause',{paused:false});await wait(1200);await api('stop',{});
  for(let i=0;i<20;i++){await wait(200);s=await api('state');if(!s.active)break}
  const manual=await api('meeting/'+s.meetings[0].id);assert.equal(manual.stopReason,'已手动停止');assert(manual.gaps[0].end>manual.gaps[0].start);
  console.log(JSON.stringify({dir,id,autoDuration:meeting.duration,peaks,segmentRMS:signal,manualDuration:manual.duration,gaps:manual.gaps,pairedSync:true,revoked:true,exported:true},null,2));
}finally{
  // Only terminate the isolated QA server after all capture processes have stopped.
  const lock=path.join(dir,'server.lock');if(fs.existsSync(lock)){try{process.kill(Number(fs.readFileSync(lock)))}catch{}}
  child.stdin.end('\n');child.kill();
}
