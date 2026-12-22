import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import {endpoint} from '../logic.mjs';
import {launch} from '../server.mjs';

// endpoint(): HTTP is allowed for any host, including LAN IPs; credentials,
// query parameters, fragments and non-HTTP(S) protocols stay rejected.
const accepted=[
  ['https://api.example.com/v1','https://api.example.com/v1/chat/completions'],
  ['http://127.0.0.1:8080/v1','http://127.0.0.1:8080/v1/chat/completions'],
  ['http://localhost:8080/v1/','http://localhost:8080/v1/chat/completions'],
  ['http://192.168.1.7:3000/v1','http://192.168.1.7:3000/v1/chat/completions'],
  ['http://10.0.0.5:8000','http://10.0.0.5:8000/chat/completions'],
  ['http://[::1]:8080/v1','http://[::1]:8080/v1/chat/completions']
];
for(const [base,expected] of accepted) assert.equal(endpoint({base},'/chat/completions'),expected,base);
const refused=[
  ['用户名', 'http://user@192.168.1.7:3000/v1'],
  ['用户名密码','http://user:secret@192.168.1.7:3000/v1'],
  ['查询参数','http://192.168.1.7:3000/v1?token=x'],
  ['锚点','http://192.168.1.7:3000/v1#frag'],
  ['非 HTTP 协议','ftp://192.168.1.7:3000/v1'],
  ['本地文件','file:///tmp/model']
];
for(const [reason,base] of refused) assert.throws(()=>endpoint({base},''),/HTTP\(S\) 地址|登录信息/,'应拒绝'+reason);
console.log('endpoint: https/localhost/LAN http accepted; credentials/query/hash/non-http rejected');

const lan=Object.values(os.networkInterfaces()).flat().find(x=>x.family==='IPv4' && !x.internal)?.address;
assert(lan,'需要一个非回环 IPv4 地址来验证局域网 HTTP 调用');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'meeting-http-'));
const wav=fs.readFileSync(new URL('../sample/meeting.wav',import.meta.url));
const segments=[{start:0,end:1,text:'Decision: ship Friday',speaker:'Alice'}];
let asrCalls=0,llmCalls=0;
const mock=http.createServer(async(req,res)=>{
  const parts=[];for await(const part of req)parts.push(part);
  if(req.url==='/v1/audio/transcriptions'){
    asrCalls++;assert(Buffer.concat(parts).includes(wav));
    res.end(JSON.stringify({segments}));
  }else if(req.url==='/v1/chat/completions'){
    llmCalls++;const body=JSON.parse(Buffer.concat(parts).toString());
    assert.equal(body.model,'fixture');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({title:'局域网服务',items:[
      {kind:'决定',segment:0,quote:segments[0].text}
    ]})}}]}));
  }else{res.writeHead(404);res.end();}
});
await new Promise(resolve=>mock.listen(0,'0.0.0.0',resolve));
const base=`http://${lan}:${mock.address().port}/v1`;
let app,cookie='';
async function request(route,data){
  const form=data instanceof FormData;
  return fetch(app.host+'/api/'+route,{method:data===undefined?'GET':'POST',
    headers:{Origin:app.host,Cookie:cookie,...(form?{}:{'Content-Type':'application/json'})},
    body:data===undefined?undefined:form?data:JSON.stringify(data)});
}
async function json(route,data,status=200){
  const res=await request(route,data),value=await res.json();
  assert.equal(res.status,status,`${route}: ${JSON.stringify(value)}`);
  return value;
}
try{
  app=await launch({dir,port:0});
  const login=await request('login',{token:new URL(app.url).hash.slice(1)});
  assert.equal(login.status,200);cookie=login.headers.get('set-cookie').split(';')[0];

  await json('providers',{kind:'asr',base,model:'fixture'});
  await json('providers',{kind:'llm',base,model:'fixture'});
  const saved=await json('providers');
  assert.equal(saved.asr.base,base);
  assert.equal(saved.llm.base,base);
  console.log(`providers: saved LAN HTTP address ${base}`);

  const form=new FormData();form.append('media',new Blob([wav]),'meeting.wav');form.append('consent','yes');
  const {id}=await json('import',form);
  await json('asr',{id,consent:true});
  assert.equal(asrCalls,1);
  const doc=await json('meeting/'+id);
  assert.deepEqual(doc.segments,segments);
  await json('llm',{id,consent:true});
  assert.equal(llmCalls,1);
  const final=await json('meeting/'+id);
  assert.equal(final.name,'局域网服务');
  assert.equal(final.items[0].quote,segments[0].text);
  console.log('LAN HTTP: ASR and LLM calls reached the saved service');

  for(const [reason,bad] of [
    ['用户名密码','http://user:secret@192.168.1.7:3000/v1'],
    ['查询参数','http://192.168.1.7:3000/v1?token=x'],
    ['锚点','http://192.168.1.7:3000/v1#frag']
  ]){
    const res=await request('providers',{kind:'llm',base:bad,model:'fixture'});
    const value=await res.json();
    assert.equal(res.status,400,reason);
    assert.match(value.error,/HTTP\(S\) 地址/);
    console.log(`${reason}: ${res.status} ${value.error}`);
  }
}finally{
  await app?.close();
  mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));
  if(path.dirname(path.resolve(dir))===path.resolve(os.tmpdir()) && path.basename(dir).startsWith('meeting-http-'))fs.rmSync(dir,{recursive:true,force:true});
}
