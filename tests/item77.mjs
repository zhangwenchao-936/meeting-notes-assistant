import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {launch} from '../server.mjs';

const root=process.cwd(),dir=fs.mkdtempSync(path.join(root,'.qa-item77-'));
const legacyId='11111111-1111-4111-8111-111111111111';
fs.copyFileSync(path.join(root,'sample','meeting.wav'),path.join(dir,legacyId+'.wav'));
fs.writeFileSync(path.join(dir,'records.json'),JSON.stringify([{
  id:legacyId,name:'旧版会议',source:'旧版 .private',created:'2026-12-01T10:00:00.000Z',
  mime:'audio/wav',ext:'wav',duration:34.85725,segments:[],items:[]
}]));
const recordings=path.join(dir,'录音'),documents=path.join(dir,'文稿');
const app=await launch({dir,port:0});
try {
  const origin=new URL(app.url).origin;
  const login=await fetch(app.url);
  assert.equal(login.status,200);
  const auth=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token:new URL(app.url).hash.slice(1)})});
  const cookie=auth.headers.get('set-cookie').split(';')[0];
  const req=(route,body,headers={})=>fetch(origin+'/api/'+route,{method:body?'POST':'GET',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined});
  const api=async(route,body)=>{const response=await req(route,body),value=await response.json();assert(response.ok,route+': '+JSON.stringify(value));return value;};
  const state=await api('state');
  assert(state.meetings.some(item=>item.id===legacyId),'legacy meeting was not readable');
  const settings=await api('settings');
  assert.equal(settings.recording.path,path.resolve(dir));
  const updated=await api('settings',{recordingDir:recordings,documentDir:documents});
  assert.equal(updated.recording.writable,true);assert.equal(updated.documents.writable,true);
  await api('start',{demo:true,consent:true});
  let current;
  for(let i=0;i<70;i++){await new Promise(resolve=>setTimeout(resolve,400));current=await api('state');if(!current.active)break;}
  assert.match(current.notice,/录音已保存/);
  const id=current.meetings[0].id,file=path.join(recordings,id+'.wav');
  assert(fs.existsSync(file),'capture was not written to configured recording directory');
  const bytes=fs.readFileSync(file);
  assert.equal(bytes.toString('ascii',0,4),'RIFF');
  assert.equal(bytes.toString('ascii',8,12),'WAVE');
  assert.equal(bytes.readUInt16LE(22),1);
  assert.equal(bytes.readUInt32LE(24),44100);
  assert.equal(bytes.readUInt16LE(34),16);
  let sum=0;
  for(let offset=44;offset<bytes.length;offset+=2){const sample=bytes.readInt16LE(offset);sum+=sample*sample;}
  assert(Math.sqrt(sum/((bytes.length-44)/2))>40,'captured WAV has no audible signal');
  const media=await req('media/'+id);
  assert.equal(media.headers.get('x-audio-channels'),'1');
  assert.equal(media.headers.get('x-audio-sample-rate'),'44100');
  const word=await req('word/'+id+'?transcript=1');
  assert.equal(word.status,200,`word export failed for ${id}`);
  assert.equal(decodeURIComponent(word.headers.get('x-document-directory')),path.resolve(documents));
  console.log(JSON.stringify({dir,legacyReadable:true,recordingDir:path.resolve(recordings),documentDir:path.resolve(documents),id,wavBytes:bytes.length,rms:Math.sqrt(sum/((bytes.length-44)/2)),wordDirectory:decodeURIComponent(word.headers.get('x-document-directory'))},null,2));
} finally {
  await app.close();
}
