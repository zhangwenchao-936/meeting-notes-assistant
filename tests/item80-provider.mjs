import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {mock} from 'node:test';
import {launch} from '../server.mjs';

const dir=fs.mkdtempSync(path.join(os.tmpdir(),'meeting-item80-'));
const sample=fs.readFileSync(new URL('../sample/meeting.wav',import.meta.url));
assert.equal(sample.readUInt32LE(24),16000);
const segments=[
  {start:0.5,end:1,text:' overlapping speech '},
  {start:0,end:0.8,text:'Decision: ship Friday',speaker:'Alice'}
];
let app,cookie,calls=0;
let respond=bytes=>{ assert(bytes.equals(sample));return {segments}; };
function provider(bytes,signal) {
  calls++;
  assert.equal(arguments.length,2);
  assert(Buffer.isBuffer(bytes));
  assert(signal instanceof AbortSignal);
  return respond(bytes,signal);
}
async function request(route,data) {
  const form=data instanceof FormData;
  return fetch(app.host+'/api/'+route,{
    method:data===undefined?'GET':'POST',
    headers:{Origin:app.host,Cookie:cookie||'',...(form?{}:{'Content-Type':'application/json'})},
    body:form?data:JSON.stringify(data)
  });
}
async function json(route,data,status=200) {
  const res=await request(route,data),value=await res.json();
  assert.equal(res.status,status,`${route}: ${JSON.stringify(value)}`);
  return value;
}
async function open(options) {
  app=await launch({dir,port:0,...options});
  const login=await request('login',{token:new URL(app.url).hash.slice(1)});
  assert.equal(login.status,200);
  cookie=login.headers.get('set-cookie').split(';')[0];
}
async function importAudio(bytes,name='meeting.wav',transcript) {
  const form=new FormData();
  form.append('media',new Blob([bytes]),name);
  form.append('consent','yes');
  if(transcript)form.append('transcript',JSON.stringify(transcript));
  return (await json('import',form)).id;
}
async function waitFor(read,predicate) {
  const end=Date.now()+30000;
  while(Date.now()<end) {
    const value=await read();
    if(predicate(value))return value;
    await new Promise(resolve=>setTimeout(resolve,150));
  }
  throw Error('Timed out waiting for synthetic capture/draft');
}
let httpCalls=0;
const httpProvider=http.createServer(async(req,res)=>{
  httpCalls++;
  const parts=[];
  for await(const part of req)parts.push(part);
  if(req.url!=='/audio/transcriptions' || !Buffer.concat(parts).includes(sample))res.writeHead(400);
  res.end(JSON.stringify({segments}));
});
await new Promise(resolve=>httpProvider.listen(0,'127.0.0.1',resolve));
const httpConfig={kind:'asr',base:`http://127.0.0.1:${httpProvider.address().port}`,model:'fixture'};
try {
  await open({asrProvider:provider});
  const id=await importAudio(sample);
  await json('asr',{id,consent:false},403);
  assert.equal(calls,0);
  const first=await request('asr',{id,consent:true});
  console.log(`consent=false: 403, calls=0; consent=true: ${first.status}, calls=${calls}, body=${await first.text()}`);
  assert.equal(first.status,200);
  assert.equal(calls,1);
  const meeting=()=>json('meeting/'+id);
  const initial=await meeting();
  const expected=[segments[1],{start:0.5,end:1,text:'overlapping speech',speaker:'匿名说话人'}];
  assert.deepEqual(initial.segments,expected);
  assert.equal(initial.processingStage,'transcript-ready');
  assert.equal(initial.items[0].quote,expected[0].text);
  const mediaPath=path.join(dir,id+'.wav');
  assert(fs.readFileSync(mediaPath).equals(sample));
  assert.equal((await json('state')).providers.asr,true);
  const exportDoc=await request('word/'+id+'?transcript=1');
  assert.equal(exportDoc.status,200);
  assert.equal(Buffer.from(await exportDoc.arrayBuffer()).readUInt32LE(0),0x04034b50);

  let captured;
  respond=bytes=>{captured=bytes;return {segments};};
  await json('start',{demo:true,autoCloud:true,consent:false},403);
  await json('start',{demo:true,autoCloud:true,consent:true});
  await waitFor(()=>json('state'),s=>s.active?.ready);
  await new Promise(resolve=>setTimeout(resolve,1100));
  await json('stop',{});
  const stopped=await waitFor(()=>json('state'),s=>!s.active && s.meetings[0].id!==id);
  const autoId=stopped.meetings[0].id;
  const auto=await waitFor(()=>json('meeting/'+autoId),d=>d.processingStage==='summary-unavailable');
  assert.equal(calls,2);
  assert.deepEqual(auto.segments,expected);
  const media=await request('media/'+autoId);
  assert.equal(media.status,200);
  assert.equal(media.headers.get('x-audio-sample-rate'),'44100');
  assert(Buffer.from(await media.arrayBuffer()).equals(captured));
  console.log('auto draft: local ASR, 44100 Hz capture, playback bytes equal, Word HTTP 200');

  await json('providers',httpConfig);
  const riff=(...chunks)=>{
    const bytes=Buffer.concat([sample.subarray(0,12),...chunks]);
    bytes.writeUInt32LE(bytes.length-8,4);
    return bytes;
  };
  const fmt=sample.subarray(12,36),data=sample.subarray(36);
  const oddChunk=Buffer.from('4a554e4b010000006100','hex'); // JUNK, one payload byte and one pad byte
  const oldRows=[{start:0,end:1,text:'Decision: original transcript',speaker:'Alice'}];
  respond=()=>({segments:[{start:0,end:1,text:'Action: new mock entry'}]});
  const brokenWavs=[
    ['12-byte header',sample.subarray(0,12)],
    ['two missing bytes',sample.subarray(0,-2)],
    ['data beyond adjusted RIFF',riff(fmt,data.subarray(0,-2))],
    ['partial chunk header',riff(fmt,data,oddChunk.subarray(0,7))],
    ['missing odd chunk pad',riff(fmt,data,oddChunk.subarray(0,-1))],
    ['short fmt',riff(Buffer.from('666d7420020000000100','hex'),data)],
    ['missing fmt',riff(data)],
    ['missing data',riff(fmt)],
    ['empty data',riff(fmt,Buffer.from('6461746100000000','hex'))],
    ['partial PCM frame',riff(fmt,Buffer.from('6461746101000000aa00','hex'))]
  ];
  const rejected=[];
  for(const [reason,bytes] of brokenWavs){
    const brokenId=await importAudio(bytes,'broken.wav',oldRows);
    const readRecord=()=>JSON.parse(fs.readFileSync(path.join(dir,'records.json'),'utf8')).find(d=>d.id===brokenId);
    const before=readRecord(),priorCalls=calls;
    assert.equal(before.items[0].quote,oldRows[0].text);
    const result=await request('asr',{id:brokenId,consent:true});
    const {error}=await result.json(),after=readRecord();
    assert(fs.readFileSync(path.join(dir,brokenId+'.wav')).equals(bytes),reason);
    rejected.push({reason,status:result.status,local:calls-priorCalls,http:httpCalls,
      stage:after.processingStage,oldRows:JSON.stringify(after.segments)===JSON.stringify(before.segments),
      oldItems:JSON.stringify(after.items)===JSON.stringify(before.items),error});
  }
  for(const row of rejected)console.log(JSON.stringify(row));
  for(const row of rejected){
    assert.equal(row.status,422,row.reason);
    assert.deepEqual([row.local,row.http,row.stage,row.oldRows,row.oldItems],[0,0,'transcription-failed',true,true],row.reason);
    assert.match(row.error,/WAV/);
  }
  const padded=riff(oddChunk,fmt,data,oddChunk);
  respond=bytes=>{assert(bytes.equals(padded));return {segments};};
  const paddedId=await importAudio(padded);
  await json('asr',{id:paddedId,consent:true});
  assert.deepEqual((await json('meeting/'+paddedId)).segments,expected);
  async function failed(fn,status,pattern) {
    respond=fn;
    const {error}=await json('asr',{id,consent:true},status);
    assert.match(error,pattern);
    const d=await meeting();
    assert.equal(d.processingStage,'transcription-failed');
    assert.equal(d.processingError,error);
    assert.deepEqual(d.segments,expected);
    assert.deepEqual(d.items,initial.items);
    assert(fs.readFileSync(mediaPath).equals(sample));
    assert.equal(httpCalls,0);
  }
  await failed(()=>{throw Error('private diagnostic');},502,/本地转写服务执行失败/);
  await failed(()=>({text:'no timestamps'}),502,/缺少时间戳/);
  await failed(()=>({segments:[]}),502,/1 至 20000/);
  await failed(()=>({segments:[{text:'no times'}]}),502,/第 1 段/);
  await failed(()=>({segments:[{start:1,end:0,text:'bad'}]}),502,/第 1 段/);
  await failed(()=>({segments:[{...segments[0],speaker:{}}]}),502,/说话人/);
  // Exercise the actual deadline branch without spending two minutes per run.
  const realTimer=globalThis.setTimeout;
  const clock=mock.method(globalThis,'setTimeout',(fn,ms,...args)=>realTimer(fn,ms===120000?25:ms,...args));
  let signal,late;
  try {
    await failed((_,s)=>{signal=s;return new Promise(resolve=>{late=resolve;});},504,/超时/);
  } finally {clock.mock.restore();}
  assert(signal.aborted);
  late({segments:[{start:0,end:1,text:'late'}]});
  assert.deepEqual((await meeting()).segments,expected);
  respond=()=>({segments});
  await json('asr',{id,consent:true});
  assert.equal((await meeting()).processingStage,'transcript-ready');
  const beforeLimit=calls;
  const mp3=await importAudio(Buffer.from('ID3fixture'),'fixture.mp3');
  await json('asr',{id:mp3,consent:true},415);
  const large=await importAudio(sample);
  fs.truncateSync(path.join(dir,large+'.wav'),25*1024*1024+1);
  await json('asr',{id:large,consent:true},413);
  assert.equal(calls,beforeLimit);
  assert.equal(httpCalls,0);
  console.log('failures: provider/segments 502, timeout 504, format 415, size 413; retained audio/transcript, retry 200, HTTP fallback calls=0');

  await json('providers',{kind:'asr',base:'',model:''});
  await app.close();app=null;
  await open({});
  assert.deepEqual((await meeting()).segments,expected);
  assert.deepEqual((await json('meeting/'+autoId)).segments,expected);
  assert.equal((await json('state')).providers.asr,false);
  await json('settings',{asrProvider:'mock'});
  const denied=await json('asr',{id,consent:true,asrProvider:'mock'},409);
  assert.equal(denied.error,'服务未配置');
  assert(!fs.readFileSync(path.join(dir,'settings.json'),'utf8').includes('asrProvider'));
  await json('providers',httpConfig);
  await json('asr',{id,consent:true});
  assert.equal(httpCalls,1);
  console.log('restart: manual and auto records readable; no provider 409, configured HTTP 200, calls=1');
} finally {
  await app?.close();
  httpProvider.closeAllConnections();
  await new Promise(resolve=>httpProvider.close(resolve));
  if(path.dirname(path.resolve(dir))===path.resolve(os.tmpdir()) && path.basename(dir).startsWith('meeting-item80-')) {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
