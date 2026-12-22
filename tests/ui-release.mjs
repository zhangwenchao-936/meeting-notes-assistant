import {spawn} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const pkg=fs.readdirSync(root).filter(n=>n.startsWith('.qa-ui-v11-')).sort((a,b)=>fs.statSync(path.join(root,b)).mtimeMs-fs.statSync(path.join(root,a)).mtimeMs)[0];
const cwd=path.join(root,pkg),data=fs.mkdtempSync(path.join(cwd,'.private-test-')),out=path.join(root,'delivery');
const server=spawn('cmd.exe',['/d','/c','Start.cmd'],{cwd,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,MINUTES_NO_OPEN:'1',MINUTES_TEST_PIPE:'1',MINUTES_DATA:data,MINUTES_PORT:'0'}});
const task=await taskSpace('会记 v1.1 试用包页面验收'),page=task.page('p1');
console.log({space:task.spaceId});
try{
  const url=await new Promise((resolve,reject)=>{
    let text='';const timer=setTimeout(()=>reject(Error('启动超时')),15000);
    server.stdout.on('data',b=>{text+=b;const m=text.match(/Windows: (\S+)\r?\n/);if(m){clearTimeout(timer);resolve(m[1]);}});
    server.on('error',reject);
  });
  await page.goto(url);
  const viewport=async(width,height,mobile)=>page.cdp('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile});
  await viewport(1440,1000,false);
  await page.waitForSelector('#workspace',{state:'visible'});
  await page.click('#recordTab');await page.click('#demo');
  await page.waitForFunction(()=>document.querySelector('#liveText').textContent.includes('录音中'));
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(out,'Meeting-Notes-v1.1-recording.png')});
  await page.waitForFunction(()=>document.querySelector('#name').textContent==='模拟会议录音',undefined,{timeout:35000});
  await page.click('#actions .row:first-child .time');
  await page.waitForFunction(()=>!document.querySelector('audio').paused && document.querySelector('audio').currentTime>8.9);
  console.log('playback',await page.evaluate(()=>document.querySelector('audio').currentTime));
  await page.click('#actions .row:first-child button:last-child');
  await page.fill('#editOwner','张工（已核对）');await page.click('#editor button[value=save]');
  await page.waitForFunction(()=>document.querySelector('#actions').textContent.includes('张工（已核对）'));
  await page.reload();await page.waitForFunction(()=>document.querySelector('#actions').textContent.includes('张工（已核对）'));
  const download=page.waitForEvent('download',{timeout:10000});
  await page.click('#word');await (await download).saveAs(path.join(data,'edited.docx'));
  await page.fill('#search','无匹配会议');
  await page.waitForSelector('#noMatches',{state:'visible'});await page.fill('#search','');
  await page.click('#meetingList button:first-child');
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(out,'Meeting-Notes-v1.1-desktop.png')});
  for(const width of [402,320]){
    await viewport(width,874,true);
    const metrics=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,target:document.querySelector('.time').getBoundingClientRect().height}));
    console.log(metrics);assert.equal(metrics.width,metrics.scroll);assert(metrics.target>=44);
    if(width===402){
      await page.screenshot({path:path.join(out,'Meeting-Notes-v1.1-mobile.png')});
      await page.click('.document-links a[href="#playback"]');
      await page.waitForFunction(()=>document.querySelector('#playback').getBoundingClientRect().top<200);
      await page.screenshot({path:path.join(out,'Meeting-Notes-v1.1-playback.png')});
    }
  }
  console.log('PASS release UI, search, recording, playback, edit, export, narrow viewport',fs.statSync(path.join(data,'edited.docx')).size);
}finally{
  const lock=path.join(data,'server.lock');
  if(fs.existsSync(lock))process.kill(Number(fs.readFileSync(lock)));
  server.stdin.end('\n');server.kill();
}
