import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import {randomUUID} from 'node:crypto';
import {launch} from '../server.mjs';
import {extract} from '../logic.mjs';
import {reconcile} from '../minutes.mjs';

const rows=[{start:4,end:8,text:'发周报，核对排期'}];
const marked=extract([{text:'行动项：周五发报告，负责人：小林；待办：核对排期，负责人：小陈。'}]);
assert.deepEqual(marked.map(x=>[x.segment,x.owner,x.date]),[[0,'小林','周五'],[0,'小陈','待确认']]);
const pair=['发周报','核对排期'].map(quote=>({kind:'行动项',quote,segment:0}));
const edited={...pair[0],text:'发送校订版周报',owner:'小林',date:'周五',reviewed:true,completed:true};
const draft={segments:rows,items:[{...pair[0],completed:true},pair[1]]};
reconcile(draft,rows,pair);
assert.equal(draft.items[0].completed,true,'未校订的完成状态被重置');
draft.items[0]=edited;
reconcile(draft,rows,[pair[1],pair[0],pair[1]]);
assert.equal(draft.items.length,2);
assert.deepEqual(draft.items.find(x=>x.quote==='发周报'),edited);
assert(!draft.items.find(x=>x.quote==='核对排期').completed);
reconcile(draft,rows,[]);
assert.equal(draft.items.length,2,'暂时漏提的行动项仍有原话依据');
reconcile(draft,[{start:4,end:8,text:'安排新任务'}],[]);
assert.equal(draft.items.find(x=>x.reviewed).segment,-1);
reconcile(draft,rows,pair);
assert.equal(draft.items.length,2);
assert.equal(draft.items.find(x=>x.completed).segment,0);
const repeated={segments:[...rows,{...rows[0],start:12,end:16}],items:[edited,{...pair[0],segment:1}]};
reconcile(repeated,[repeated.segments[1]],[pair[0]]);
assert.equal(repeated.items.find(x=>x.completed).segment,-1,'不能把已消失的原话绑定到另一次发言');
assert(!repeated.items.find(x=>x.segment===0).completed);
const shared=['小林','小陈'].map(owner=>({kind:'行动项',segment:0,quote:rows[0].text,owner}));
const history={segments:rows,items:[{...shared[0],text:'校订的周报',owner:'林工',reviewed:true,completed:true},shared[1]]};
reconcile(history,rows,[shared[1],shared[0]]);
assert.equal(history.items.length,2,'旧版同句校订不能多出一项');
assert.equal(history.items.find(x=>x.completed).owner,'林工');
assert(!history.items.find(x=>x.owner==='小陈').completed);
const assigned={segments:rows,items:[{...shared[0],owner:'待确认'}]};
reconcile(assigned,rows,shared);
assert.equal(assigned.items.length,2);
assigned.items[0]={...assigned.items[0],completed:true};
reconcile(assigned,rows,[{...shared[0],owner:'待确认'}]);
reconcile(assigned,rows,[shared[1],shared[0]]);
assert.equal(assigned.items.length,2);
assert.equal(assigned.items.find(x=>x.completed).owner,'小林');
console.log('通过：完成状态、同句独立、乱序去重、缺项、失去和恢复引用');

const dir=fs.mkdtempSync(path.resolve('.qa-todos-'));
const sample=fs.readFileSync('sample/meeting.wav');
const segments=JSON.parse(fs.readFileSync('sample/transcript.json'));
const legacy={id:randomUUID(),name:'上线评审',ext:'wav',mime:'audio/wav',segments,items:extract(segments)};
fs.writeFileSync(path.join(dir,legacy.id+'.wav'),sample);
const records=path.join(dir,'records.json'),initial=JSON.stringify([legacy]);
fs.writeFileSync(records,initial);
const transcript=[{start:1,end:4,text:'行动项：小林发周报，小陈核对排期。'},{start:5,end:8,text:'行动项：周五确认参会名单。'}];
const items=['小林发周报','小陈核对排期','周五确认参会名单'].map((quote,i)=>({
  kind:'行动项',quote,segment:i===2?1:0,owner:['小林','小陈','未知'][i],date:i===2?'周五':''
}));
const mock=http.createServer(async(req,res)=>{
  for await(const _ of req){}
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify({items})}}]}));
});
await new Promise(resolve=>mock.listen(0,'127.0.0.1',resolve));
let app,cookie;
async function api(route,body,status=200){
  const response=await fetch(app.host+'/api/'+route,{method:body?'POST':'GET',headers:{Origin:app.host,Cookie:cookie||''},
    body:body instanceof FormData?body:JSON.stringify(body)});
  assert.equal(response.status,status,route+' HTTP '+response.status);
  if(route==='login')cookie=response.headers.get('set-cookie').split(';')[0];
  return response.json();
}
async function start(){
  app=await launch({dir,port:0});
  await api('todos',undefined,401);
  await api('login',{token:new URL(app.url).hash.slice(1)});
}
const toggle=(t,completed,status)=>api('todos',{id:t.id,index:t.index,original:JSON.stringify(t.item),completed},status);
try{
  await start();
  assert.equal((await api('todos')).length,2);
  assert.equal(fs.readFileSync(records,'utf8'),initial);
  const form=new FormData();
  form.set('media',new Blob([sample]),'合成录音.wav');form.set('name','项目周会');
  form.set('consent','yes');form.set('transcript',JSON.stringify(transcript));
  const {id}=await api('import',form);
  await api('providers',{kind:'llm',base:`http://127.0.0.1:${mock.address().port}/v1`,model:'本机样例'});
  await api('llm',{id,consent:true});
  const list=await api('todos');
  assert.equal(list.length,5,'两场会议应有五个独立行动项');
  const first=list.find(t=>t.item.owner==='小林'),other=list.find(t=>t.id===legacy.id);
  const decision=legacy.items.findIndex(i=>i.kind==='决定');
  await toggle({id:legacy.id,index:decision,item:legacy.items[decision]},true,400);
  await toggle(first,'yes',400);
  await toggle(first,true);
  await toggle(first,true,409);
  await toggle(other,true);
  await app.close();app=null;
  await start();
  const reopened=await api('todos');
  assert.equal(reopened.filter(t=>!t.item.completed).length,3);
  assert(!reopened.find(t=>t.item.owner==='小陈').item.completed);
  const done=reopened.find(t=>t.id===id && t.item.completed);
  await api('edit',{id,index:done.index,original:JSON.stringify(done.item),text:'发送校订版周报',owner:'林工',date:'周四'});
  await api('metadata',{id,originalName:'项目周会',name:'项目周会',originalCategory:'',category:'甲项目'});
  items.reverse();items.push(items[0]);
  await api('llm',{id,consent:true});
  await api('subtitles',{id,consent:true,text:JSON.stringify(transcript)});
  await api('llm',{id,consent:true});
  const after=await api('todos');
  assert.equal(after.length,5);
  assert.equal(after.filter(t=>t.category==='甲项目').length,3);
  const reviewed=after.find(t=>t.item.reviewed);
  assert.deepEqual([reviewed.item.text,reviewed.item.owner,reviewed.item.date,reviewed.item.completed,reviewed.start],
    ['发送校订版周报','林工','周四',true,1]);
  assert.equal(after.filter(t=>!t.category && t.item.completed).length,1);
  await toggle(reviewed,false);
  assert.equal((await api('todos')).filter(t=>!t.item.completed).length,4);
  await api('correct',{id,index:0,original:transcript[0].text,text:'原话已修改，待核对。'});
  const changed=await api('todos');
  assert.equal(changed.filter(t=>t.id===id && t.start===null).length,2);
  assert.equal(changed.find(t=>t.item.date==='周五').start,5);
  const audio=await fetch(app.host+'/api/media/'+id,{headers:{Cookie:cookie,Range:'bytes=0-43'}});
  assert.equal(audio.status,206);
  assert.equal(Buffer.from(await audio.arrayBuffer()).readUInt32LE(24),16000);
  console.log('通过：旧会议只读加载，2 场 5 项，完成 2 项重启剩 3 项，改分类、校订、重出稿、重开剩 4 项，录音 206');
}finally{
  await app?.close();mock.closeAllConnections();await new Promise(resolve=>mock.close(resolve));
}

// The first pass quotes a whole line. Later model passes may shorten the
// quote, split the line, or return the tasks in a different order.
{
  const segments=[{start:3,end:7,text:'行动项：张工周五发周报，负责人：张工'}];
  const full={kind:'行动项',segment:0,quote:segments[0].text,owner:'张工',date:'周五'};
  const short={...full,quote:'张工周五发周报'};
  const record={segments,items:[{...full,text:'发校订版周报',completed:true,reviewed:true}]};
  for(const extraction of [[short,short],[full],[short]]){
    reconcile(record,segments,extraction);
    assert.equal(record.items.length,1,'整句和唯一对应的短引用不能重复生成任务');
    assert.equal(record.items[0].text,'发校订版周报');
    assert.equal(record.items[0].completed,true);
  }
  const whole={kind:'行动项',segment:0,quote:rows[0].text};
  const split={segments:rows,items:[whole]};
  reconcile(split,rows,pair);
  assert.deepEqual(split.items.map(x=>x.quote).sort(),pair.map(x=>x.quote).sort());
  split.items[0]={...split.items[0],completed:true};
  reconcile(split,rows,[whole]);
  assert.equal(split.items.length,2,'再次套用整句规则时不能多出第三条');
  assert.equal(split.items.filter(x=>x.completed).length,1);
  const confirmed={segments:rows,items:[{...whole,text:'周报和排期一起发',reviewed:true,completed:true}]};
  reconcile(confirmed,rows,pair);
  assert.deepEqual(confirmed.items.map(x=>[x.text,x.completed]),[['周报和排期一起发',true]]);
  const legacyDuplicates={segments:rows,items:[pair[0],{...pair[0],completed:true},pair[1]]};
  reconcile(legacyDuplicates,rows,[pair[1],pair[0]]);
  assert.equal(legacyDuplicates.items.length,2);
  assert.equal(legacyDuplicates.items.find(x=>x.completed).quote,'发周报');
  console.log('通过：长短引用、分拆与合并、旧记录去重、保留人工确认的整项');
}
