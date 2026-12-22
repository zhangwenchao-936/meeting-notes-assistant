// Run with ego-browser nodejs from the project folder (see tests/ui.mjs).
import {launch} from '../server.mjs';
import {extract} from '../logic.mjs';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';

const root=fileURLToPath(new URL('../',import.meta.url));
const dir=fs.mkdtempSync(path.join(root,'.qa-todos-ui-'));
const task=await taskSpace('T-6'),page=task.page('p1');
console.log({space:task.spaceId});
const segments=JSON.parse(fs.readFileSync(path.join(root,'sample/transcript.json')));
const a={id:randomUUID(),name:'上线评审',source:'合成样例',ext:'wav',mime:'audio/wav',segments,items:extract(segments)};
const b={...a,id:randomUUID(),name:'项目周会',category:'甲项目',segments:[
  {start:1,end:4,text:'小林发周报，小陈核对排期。'},{start:5,end:8,text:'周五确认名单。'}
],items:['小林发周报','小陈核对排期','周五确认名单'].map((quote,i)=>({
  kind:'行动项',segment:i===2?1:0,quote,owner:['小林','小陈'][i],date:i===2?'周五':''
}))};
for(const d of [a,b])fs.copyFileSync(path.join(root,'sample/meeting.wav'),path.join(dir,d.id+'.wav'));
fs.writeFileSync(path.join(dir,'records.json'),JSON.stringify([b,a]));
let app;
const click=selector=>page.click(selector);
const count=n=>page.waitForFunction(n=>document.querySelectorAll('#todoList li').length===n,n,{timeout:5000});
async function open(n){
  app=await launch({dir,port:0});
  await page.goto(app.url);
  await page.waitForSelector('#workspace',{state:'visible'});
  await click('#homeTab');await click('#todosHome');await count(n);
}
try{
  await open(5);
  const list=await page.evaluate(()=>document.querySelector('#todoList').textContent);
  assert(list.includes('负责人 待确认') && list.includes('期限 待确认') && list.includes('未分类'));
  await click('#todoList li:first-child .todo-toggle');await count(4);
  await click('#todoList li:last-child .todo-toggle');await count(3);
  await app.close();app=null;
  await open(3);
  await page.selectOption('#todoProject','甲项目');await count(2);
  await page.selectOption('#todoOwner','小陈');await count(1);
  await page.selectOption('#todoStatus','已完成');await count(0);
  await page.selectOption('#todoOwner','小林');await count(1);
  await click('.todo-toggle');await count(0);
  await click('#resetTodos');await count(4);
  await page.selectOption('#todoProject','未分类');await count(1);
  await click('.todo-link');
  await page.waitForFunction(()=>document.querySelector('#quotes .is-playing')?.textContent.includes('发测试报告') &&
    !document.querySelector('audio').paused && document.querySelector('audio').currentTime>9.1,undefined,{timeout:5000});
  const result=await page.evaluate(()=>({name:document.querySelector('#name').textContent,
    source:document.activeElement.textContent,time:document.querySelector('audio').currentTime}));
  console.log('回听',result);
  assert.equal(result.name,a.name);assert(result.time<13.02);assert(result.source.includes('发测试报告'));
  await click('#togglePlay');
  await click('#editMetadata');await page.fill('#metadataCategory','乙项目');
  await click('#metadataDialog [value=save]');
  await page.waitForFunction(()=>document.querySelector('#categoryText').textContent.includes('乙项目'));
  await click('#backToTodos');
  await page.waitForSelector('#todoProject option[value="v:乙项目"]',{state:'attached'});
  await page.selectOption('#todoProject','乙项目');await count(1);
  await page.selectOption('#todoStatus','全部状态');await count(2);
  assert.equal(await page.evaluate(()=>document.querySelectorAll('#todoList li.done').length),1);
  console.log('通过：页面 5 → 3 → 重启 3 → 重开 4，三项组合筛选，原话回听，整场改分类后仍为 1 已完成、1 未完成');
  await app.close();app=null;
  a.expired=true;
  b.items[0].segment=-1;b.items[0].needsReview=true;
  fs.writeFileSync(path.join(dir,'records.json'),JSON.stringify([b,a]));
  await open(5);
  await click('.todo-link:has-text("原话待核对")');
  await page.waitForSelector('#overview',{state:'visible'});
  assert(await page.evaluate(()=>document.querySelector('audio').paused && document.querySelector('#actions .time').disabled));
  await click('#backToTodos');
  await click('.todo-link:has-text("录音已到期") >> nth=0');
  await page.waitForSelector('#playback',{state:'visible'});
  assert(await page.evaluate(()=>document.activeElement.textContent.includes('发测试报告') &&
    document.querySelector('audio').paused && !document.querySelector('audio').hasAttribute('src')));
  console.log('通过：缺失引用只开原会议，过期录音仍能查阅原话，两种情况均不播放');
}finally{await app?.close();}
