import {launch} from '../server.mjs';
import {fileURLToPath} from 'node:url';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
const root=fileURLToPath(new URL('../',import.meta.url));
const task=await taskSpace('会议助手首版回放校订验收'),page=task.page('p1');
console.log({space:task.spaceId});
const app=await launch({dir:fs.mkdtempSync(path.join(root,'.qa-ui-')),port:0});
try{
  await page.goto(app.url);
  await page.waitForSelector('#workspace',{state:'visible'});
  await page.click('#recordTab');await page.click('#demo');
  await page.waitForSelector('#live',{state:'visible'});
  await page.waitForFunction(()=>document.querySelector('#name').textContent==='模拟会议录音',undefined,{timeout:40000});
  await page.click('#actions .row:first-child .time');
  await page.waitForFunction(()=>!document.querySelector('audio').paused && document.querySelector('audio').currentTime>8.9);
  console.log('Playback seconds',await page.evaluate(()=>document.querySelector('audio').currentTime));
  await page.click('#actions .row:first-child button:last-child');
  await page.fill('#editOwner','张工已确认');await page.click('#editor button[value=save]');
  await page.waitForFunction(()=>document.querySelector('#actions').textContent.includes('张工已确认'));
  await page.reload();await page.waitForFunction(()=>document.querySelector('#actions').textContent.includes('张工已确认'));
  const result=await page.evaluate(()=>({title:document.querySelector('#name').textContent,actions:document.querySelector('#actions').textContent}));
  assert(result.actions.includes('待确认'));
  console.log(result);
}finally{await app.close()}
