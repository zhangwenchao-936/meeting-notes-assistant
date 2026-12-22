import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {launch} from '../server.mjs';
import {feishu} from '../logic.mjs';
const dir=fs.mkdtempSync(path.join(process.cwd(),'.qa-provider-'));
const rows=JSON.parse(fs.readFileSync('sample/transcript.json')),wav=fs.readFileSync('sample/meeting.wav');
let broken=false,asrCalls=0,llmCalls=0;
const mock=http.createServer(async(req,res)=>{
  const chunks=[];for await(const x of req)chunks.push(x);const payload=Buffer.concat(chunks);
  assert.equal(req.headers.authorization,'Bearer fixture');
  if(broken){res.writeHead(503);return res.end();}
  let data;
  if(req.url==='/v1/audio/transcriptions'){
    asrCalls++;assert(payload.includes(wav));assert(payload.includes(Buffer.from('asr-fixture')));
    data={segments:rows};
  }else{
    llmCalls++;assert.equal(req.url,'/v1/chat/completions');assert.equal(JSON.parse(payload).model,'llm-fixture');
    const segments=JSON.parse(JSON.parse(payload).messages[1].content);
    data={choices:[{message:{content:JSON.stringify({title:'模型标题',items:segments.length<2?[]:[{kind:'决定',segment:1,quote:rows[1].text,owner:'不存在',date:'下周一'}]})}}]};
  }
  res.end(JSON.stringify(data));
});
await new Promise(r=>mock.listen(0,'127.0.0.1',r));
const base='http://127.0.0.1:'+mock.address().port+'/v1';
fs.writeFileSync(path.join(dir,'providers.json'),JSON.stringify({asr:{base,model:'asr-fixture',key:'fixture'},llm:{base,model:'llm-fixture',key:'fixture'}}));
let app=await launch({dir,port:0});
let cookie='';
async function req(route,b){
  const form=b instanceof FormData;
  return fetch(app.host+'/api/'+route,{method:b===undefined?'GET':'POST',headers:{Origin:app.host,Cookie:cookie,...(form?{}:{'Content-Type':'application/json'})},body:b===undefined?undefined:form?b:JSON.stringify(b)});
}
async function login(){cookie=(await req('login',{token:new URL(app.url).hash.slice(1)})).headers.get('set-cookie').split(';')[0];}
try{
  await login();
  const f=new FormData();f.append('media',new Blob([wav]),'meeting.wav');f.append('consent','yes');f.append('name','测试录音');
  const {id}=await (await req('import',f)).json();assert(id);
  assert.equal((await req('asr',{id})).status,403);
  assert.equal((await req('asr',{id,consent:true})).status,200);
  assert.equal((await req('llm',{id,consent:true})).status,200);
  let d=await (await req('meeting/'+id)).json();assert.equal(d.items[0].owner,'待确认');assert.equal(d.name,'测试录音');
  broken=true;assert.equal((await req('asr',{id,consent:true})).status,502);
  assert.deepEqual(Buffer.from(await (await req('media/'+id)).arrayBuffer()),wav);
  broken=false;assert.equal((await req('asr',{id,consent:true})).status,200);
  assert.equal((await req('retention',{id,days:1})).status,200);
  const {id:second}=await (await req('import',f)).json();
  await app.close();app=null;
  const file=path.join(dir,'records.json'),records=JSON.parse(fs.readFileSync(file));
  const legacy=records.find(x=>x.id===second);delete legacy.nameSource;delete legacy.category;legacy.name='历史会议';
  legacy.segments=rows;
  records.find(d=>d.id===id).expires='2000-01-01T00:00:00Z';fs.writeFileSync(file,JSON.stringify(records));
  app=await launch({dir,port:0});await login();
  assert.equal((await req('media/'+id)).status,410);assert(!fs.existsSync(path.join(dir,id+'.wav')));
  d=await (await req('meeting/'+id)).json();assert.equal(d.segments.length,4);assert(d.items.length);
  assert.equal((await req('media/'+second)).status,200);
  assert.equal((await req('llm',{id:second,consent:true})).status,200);
  assert.equal((await (await req('meeting/'+second)).json()).name,'历史会议');
  const short=new FormData();short.append('media',new Blob([wav]),'短录音.wav');short.append('consent','yes');
  short.append('transcript',JSON.stringify([{start:0,end:1,speaker:'A',text:'好。'}]));
  const shortId=(await (await req('import',short)).json()).id;
  assert.equal((await req('llm',{id:shortId,consent:true})).status,200);
  assert.equal((await (await req('meeting/'+shortId)).json()).name,'短录音.wav');
  const calls=[];
  const cloud=await feishu('fixture','a'.repeat(24),async(url,opts)=>{
    url=String(url);
    calls.push(url);
    if(url.endsWith('/media'))return Response.json({code:0,data:{download_url:'https://test.feishu.cn/fixture.wav'}});
    if(url.includes('/transcript'))return new Response('1\n00:00:00,000 --> 00:00:01,000\n<v 张工>决定：启用。</v>');
    assert(!opts.headers.Authorization);return new Response(wav);
  });
  assert.equal(cloud.rows[0].speaker,'张工');assert.deepEqual(cloud.bytes,wav);
  console.log({asrCalls,llmCalls,cloudRequests:calls.length,failedModel:502,retry:true,expiredMedia:410,otherMedia:200});
}finally{await app?.close();mock.closeAllConnections();await new Promise(r=>mock.close(r));}
