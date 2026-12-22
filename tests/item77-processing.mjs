import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {launch} from '../server.mjs';

const root=process.cwd(),dir=fs.mkdtempSync(path.join(root,'.qa-item77-processing-'));
const sample=fs.readFileSync(path.join(root,'sample','meeting.wav'));
const rows=[
  {start:0,end:1,speaker:'Alice',text:'Decision: ship Friday'},
  {start:1,end:2,speaker:'Bob',text:'Action: Alice will publish notes'}
];

const mock=http.createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk;
  if(req.url.endsWith('/audio/transcriptions')){
    if(mock.failAsr){res.writeHead(503);res.end('temporary failure');return;}
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({segments:rows}));
    return;
  }
  if(req.url.endsWith('/chat/completions')){
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({
      title:'Friday launch',
      items:[
        {kind:'决定',segment:0,quote:rows[0].text,owner:'',date:''},
        {kind:'行动项',segment:1,quote:rows[1].text,owner:'Alice',date:''}
      ]
    })}}]}));
    return;
  }
  res.writeHead(404);res.end();
});
await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+mock.address().port+'/v1';
const app=await launch({dir,port:0});
let appRunning=true;
try{
  const origin=new URL(app.url).origin;
  const login=await fetch(app.url);
  assert.equal(login.status,200);
  const auth=await fetch(origin+'/api/login',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:JSON.stringify({token:new URL(app.url).hash.slice(1)})});
  assert.equal(auth.status,200);
  const cookie=auth.headers.get('set-cookie').split(';')[0];
  const req=(route,body)=>fetch(origin+'/api/'+route,{method:body===undefined?'GET':'POST',headers:{Origin:origin,Cookie:cookie,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  const api=async(route,body)=>{const response=await req(route,body),value=await response.json();return {response,value};};
  const waitFor=async(predicate,message)=>{const end=Date.now()+30000;while(Date.now()<end){if(predicate((await api('state')).value))return;await new Promise(resolve=>setTimeout(resolve,200));}throw Error(message);};
  await api('start',{demo:true,consent:true,autoCloud:true});
  await waitFor(s=>s.active?.ready,'demo recorder did not become ready');
  await api('stop',{});
  await waitFor(s=>!s.active,'demo recorder did not stop');
  let stopped=(await api('state')).value.meetings[0];
  assert.notEqual(stopped.id,'sample');
  stopped=(await api('meeting/'+stopped.id)).value;
  assert.equal(stopped.processingStage,'transcription-failed');
  assert.match(stopped.processingError,/ASR 未配置/);
  assert(stopped.duration>0);

  const imported=await fetch(origin+'/api/import',{method:'POST',headers:{Origin:origin,Cookie:cookie},body:(()=>{const form=new FormData();form.append('media',new Blob([sample],{type:'audio/wav'}),'synthetic.wav');form.append('consent','yes');return form;})()});
  assert.equal(imported.status,200);
  const id=(await imported.json()).id;
  let loaded=(await api('meeting/'+id)).value;
  assert.equal(loaded.segments.length,0);
  assert.equal(loaded.processingStage,undefined);

  let result=await api('asr',{id,consent:true});
  assert.equal(result.response.status,409);
  loaded=(await api('meeting/'+id)).value;
  assert.equal(loaded.segments.length,0);

  await api('providers',{kind:'asr',base,model:'test-asr'});
  await api('providers',{kind:'llm',base,model:'test-llm'});
  mock.failAsr=true;
  result=await api('asr',{id,consent:true});
  assert.equal(result.response.status,502);
  loaded=(await api('meeting/'+id)).value;
  assert.equal(loaded.processingStage,'transcription-failed');
  assert.match(loaded.processingError,/HTTP 503/);
  assert.equal(loaded.segments.length,0);

  mock.failAsr=false;
  result=await api('asr',{id,consent:true});
  assert.equal(result.response.status,200);
  loaded=(await api('meeting/'+id)).value;
  assert.equal(loaded.processingStage,'transcript-ready');
  assert.equal(loaded.segments.length,2);
  result=await api('llm',{id,consent:true});
  assert.equal(result.response.status,200);
  loaded=(await api('meeting/'+id)).value;
  assert.equal(loaded.processingStage,'complete');
  assert.equal(loaded.name,'Friday launch');
  assert.equal(loaded.items.length,2);
  assert.equal(loaded.segments[1].text,rows[1].text);

  await app.close();
  appRunning=false;
  const reopened=await launch({dir,port:0});
  try{
    const reopenedOrigin=new URL(reopened.url).origin;
    const reopenedAuth=await fetch(reopenedOrigin+'/api/login',{method:'POST',headers:{Origin:reopenedOrigin,'Content-Type':'application/json'},body:JSON.stringify({token:new URL(reopened.url).hash.slice(1)})});
    const reopenedCookie=reopenedAuth.headers.get('set-cookie').split(';')[0];
    const persisted=await fetch(reopenedOrigin+'/api/meeting/'+id,{headers:{Origin:reopenedOrigin,Cookie:reopenedCookie}});
    const reopenedDoc=await persisted.json();
    assert.equal(reopenedDoc.processingStage,'complete');
    assert.equal(reopenedDoc.name,'Friday launch');
    assert.equal(reopenedDoc.segments.length,2);
    assert.equal(reopenedDoc.items.length,2);
  }finally{
    await reopened.close();
  }
  console.log(JSON.stringify({id,failedStage:'transcription-failed',successStage:'complete',segments:2,items:2,reopened:true},null,2));
}finally{
  mock.closeAllConnections();
  await new Promise(resolve=>mock.close(resolve));
  if(appRunning)await app.close();
}
