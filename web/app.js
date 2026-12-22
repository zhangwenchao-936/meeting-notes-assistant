'use strict';
const $=id=>document.getElementById(id);
let state, doc, selected='', busy=false, loading=false, exportedPath='';
let playbackRows=[], nextRow=0, lastPosition=-1;
const highlighted=new Set(), waveCache=new Map();
let mediaUrl='', waveAbort=null, waveValues=null, waveStarted=false;
let levelIdentity='', levelHistory=[];
const node=(tag,text,cls)=>{const e=document.createElement(tag);e.textContent=text;if(cls)e.className=cls;return e;};
const msg=text=>{$('notice').hidden=!text;$('notice').textContent=text;};
async function api(route,data){
  const form=data instanceof FormData;
  const res=await fetch('/api/'+route,data===undefined?{}:{method:'POST',headers:form?{}:{'Content-Type':'application/json'},body:form?data:JSON.stringify(data)});
  if(res.status===401){sequence++;setMedia('');waveCache.clear();}
  const obj=await res.json();
  if(!res.ok)throw Object.assign(new Error(obj.error),{status:res.status});
  return obj;
}
function options(select,items){
  const value=select.value;
  if(JSON.stringify(items)===select.dataset.items)return;
  select.dataset.items=JSON.stringify(items);select.replaceChildren(...items.map(([label,v])=>new Option(label,v)));
  if(items.some(([,v])=>v===value))select.value=value;
}
function time(t){const s=Math.floor(t);return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;}
function setTransportVisible(visible){
  const transport=$('transport');
  if(transport)transport.hidden=!visible;
}
function canvasSurface(id){
  const canvas=$(id);
  if(!canvas)return;
  const rect=canvas.getBoundingClientRect(),ratio=window.devicePixelRatio||1;
  if(!rect.width||!rect.height)return;
  const width=Math.max(1,Math.round(rect.width*ratio)),height=Math.max(1,Math.round(rect.height*ratio));
  if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
  const ctx=canvas.getContext('2d'),style=getComputedStyle(canvas);
  const accent=style.getPropertyValue('--accent').trim()||'#60758a';
  const track=style.getPropertyValue('--track').trim()||'#dfe6ea';
  if(!ctx)return;
  ctx.clearRect(0,0,width,height);
  return {ctx,width,height,ratio,accent,track};
}
function drawWave(progress=0){
  const surface=canvasSurface('playWave');
  if(!surface)return;
  const {ctx,width,height,ratio,accent,track}=surface;
  const values=waveValues;
  if(!values?.length){
    ctx.fillStyle=track;ctx.fillRect(0,Math.floor(height/2)-ratio,width,Math.max(2,ratio*2));
    ctx.fillStyle=accent;ctx.fillRect(0,Math.floor(height/2)-ratio,width*Math.max(0,Math.min(1,progress)),Math.max(2,ratio*2));return;
  }
  const mid=height/2,columns=Math.min(values.length,Math.max(1,Math.floor(width/(4*ratio))));
  const pitch=width/columns;
  for(let x=0;x<columns;x++){
    let peak=0;
    for(let i=Math.floor(x*values.length/columns);i<Math.floor((x+1)*values.length/columns);i++)peak=Math.max(peak,values[i]);
    const bar=Math.max(ratio,peak*height*.92);
    ctx.fillStyle=x/columns<progress?accent:track;
    ctx.fillRect((x+.15)*pitch,mid-bar/2,pitch*.7,bar);
  }
}
function drawLevels(){
  if(!levelHistory.length)return;
  const surface=canvasSurface('levelHistory');
  if(!surface)return;
  const {ctx,width,height,ratio,accent,track}=surface;
  for(let channel=0;channel<2;channel++){
    ctx.strokeStyle=channel?track:accent;ctx.lineWidth=Math.max(1,ratio);
    ctx.beginPath();
    levelHistory.forEach((sample,index)=>{
      const x=width-(levelHistory.length-1-index)*width/120-ratio;
      const value=Math.max(0,Math.min(32768,sample[channel]))/32768;
      const y=ratio+(height-2*ratio)*(channel+1-value)/2;
      if(index)ctx.lineTo(x,y);else ctx.moveTo(x,y);
      if(levelHistory.length===1)ctx.lineTo(x-ratio,y);
    });
    ctx.stroke();
  }
}
function highlight(row,on){
  row.line.classList.toggle('is-playing',on);
  row.button.classList.toggle('is-playing',on);
  row.icon.setAttribute('href',on?'#i-audio-lines':'#i-play');
  if(on)row.button.setAttribute('aria-current','time');else row.button.removeAttribute('aria-current');
  if(on)highlighted.add(row);else highlighted.delete(row);
}
function clearHighlights(){
  for(const row of highlighted)highlight(row,false);
  nextRow=0;lastPosition=-1;
}
function syncHighlights(current,playing){
  if(!playing){clearHighlights();return;}
  if(current<lastPosition)clearHighlights();
  for(const row of highlighted)if(row.end<=current)highlight(row,false);
  while(nextRow<playbackRows.length && playbackRows[nextRow].start<=current){
    const row=playbackRows[nextRow++];
    if(current<row.end)highlight(row,true);
  }
  lastPosition=current;
}
function updatePlaybackUI(){
  const player=$('player'),duration=Number.isFinite(player?.duration)?player.duration:0,current=player?.currentTime||0;
  const ratio=duration>0?Math.max(0,Math.min(1,current/duration)):0;
  const position=$('position');
  position.value=String(Math.round(ratio*1000));position.disabled=!duration;
  position.setAttribute('aria-valuetext',`${time(current)} / ${time(duration)}`);
  if($('elapsed'))$('elapsed').textContent=time(current);
  if($('duration'))$('duration').textContent=time(duration);
  const toggle=$('togglePlay');
  if(toggle){
    const playing=!!player&&!player.paused&&!player.ended;
    toggle.setAttribute('aria-pressed',String(playing));
    toggle.title=playing?'暂停回放':'播放录音';
    toggle.setAttribute('aria-label',toggle.title);
  }
  drawWave(ratio);
  syncHighlights(current,!!mediaUrl&&!player.paused&&!player.ended&&!player.error);
}
function bindPlayback(){
  const player=$('player');if(!player||player.dataset.playbackBound)return;
  player.dataset.playbackBound='true';
  ['timeupdate','play','pause','ended','seeked','loadedmetadata','durationchange'].forEach(event=>player.addEventListener(event,updatePlaybackUI));
  player.addEventListener('loadedmetadata',()=>{if(mediaUrl && !player.error){setTransportVisible(true);if(state?.host)void loadWaveform();}});
  player.addEventListener('play',()=>{if(mediaUrl)void loadWaveform();});
  player.addEventListener('error',()=>{if(!player.error||!mediaUrl)return;cancelWave();setTransportVisible(false);clearHighlights();msg('录音回放失败，文件可能没有有效音频数据或当前设备不支持该格式。');});
  $('togglePlay')?.addEventListener('click',async()=>{try{if(player.paused)await player.play();else player.pause();}catch{msg('录音回放失败，请检查 WAV 文件、输出设备或浏览器权限。');}});
  $('rewind10')?.addEventListener('click',()=>{player.currentTime=Math.max(0,(player.currentTime||0)-10);updatePlaybackUI();});
  $('forward10')?.addEventListener('click',()=>{player.currentTime=Math.min(player.duration||0,(player.currentTime||0)+10);updatePlaybackUI();});
  $('position').addEventListener('input',e=>{
    if(Number.isFinite(player.duration))player.currentTime=Number(e.target.value)/1000*player.duration;
    updatePlaybackUI();
  });
  $('speed').onchange=()=>{player.defaultPlaybackRate=player.playbackRate=Number($('speed').value);};
  const repaint=()=>{updatePlaybackUI();drawLevels();};
  const observer=new ResizeObserver(repaint);
  for(const id of ['playWave','levelHistory'])if($(id))observer.observe($(id));
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change',repaint);
}
function parseWave(bytes){
  const text=(start,end)=>String.fromCharCode(...bytes.subarray(start,end));
  if(bytes.length<44||text(0,4)!=='RIFF'||text(8,12)!=='WAVE')return null;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let channels=0,bits=0,dataStart=0,dataEnd=0;
  for(let offset=12;offset+8<=bytes.length;){
    const size=view.getUint32(offset+4,true),start=offset+8,end=start+size;
    if(end>bytes.length)return null;
    const tag=text(offset,offset+4);
    if(tag==='fmt '&&size>=16){if(view.getUint16(start,true)!==1)return null;channels=view.getUint16(start+2,true);bits=view.getUint16(start+14,true);}
    if(tag==='data'){dataStart=start;dataEnd=end;break;}
    offset=end+(size%2);
  }
  if(!channels||![8,16,24,32].includes(bits)||!dataEnd)return null;
  const stride=channels*bits/8,frames=Math.floor((dataEnd-dataStart)/stride),values=[];
  if(!frames)return null;
  const step=Math.max(1,Math.ceil(frames/320));
  for(let frame=0;frame<frames;frame+=step){
    let peak=0;
    for(let f=frame;f<Math.min(frames,frame+step);f++)for(let channel=0;channel<channels;channel++){
      const at=dataStart+f*stride+channel*bits/8;let value;
      if(bits===8)value=(bytes[at]-128)/128;
      else if(bits===16)value=view.getInt16(at,true)/32768;
      else if(bits===24){const n=bytes[at]|bytes[at+1]<<8|bytes[at+2]<<16;value=(n&0x800000?n|0xff000000:n)/8388608;}
      else value=view.getInt32(at,true)/2147483648;
      peak=Math.max(peak,Math.abs(value));
    }
    values.push(peak);
  }
  return values;
}
function cancelWave(){
  waveAbort?.abort();waveAbort=null;waveValues=null;
}
function setMedia(url){
  if(mediaUrl===url)return;
  cancelWave();clearHighlights();
  mediaUrl=url;waveStarted=false;setTransportVisible(false);
  const player=$('player');player.pause();
  if(url)player.src=url;else player.removeAttribute('src');
  player.load();
}
async function loadWaveform(){
  const url=mediaUrl,connection=navigator.connection;
  if(!url||waveStarted||connection?.saveData||['slow-2g','2g'].includes(connection?.effectiveType))return;
  waveStarted=true;
  if(waveCache.has(url)){waveValues=waveCache.get(url);updatePlaybackUI();return;}
  const controller=new AbortController(),signal=controller.signal;
  waveAbort=controller;
  try{
    const head=await fetch(url,{method:'HEAD',signal});
    if(signal.aborted)return;
    const length=Number(head.headers.get('content-length'));
    if(head.status===401||head.status===410){waveCache.clear();setMedia('');return;}
    if(!head.ok||length<=0||length>1024*1024||!Number.isSafeInteger(length))return;
    const response=await fetch(url,{signal});
    if(signal.aborted)return;
    if(response.status===401||response.status===410){waveCache.clear();setMedia('');return;}
    if(!response.ok||Number(response.headers.get('content-length'))!==length){controller.abort();return;}
    const bytes=new Uint8Array(await response.arrayBuffer());
    if(signal.aborted||bytes.length!==length)return;
    waveValues=parseWave(bytes);
    if(waveValues){
      // Retain only the peaks of the last eight recordings, never the WAV bytes.
      if(waveCache.size>=8)waveCache.delete(waveCache.keys().next().value);
      waveCache.set(url,waveValues);
    }
    updatePlaybackUI();
  }catch{/* Playback still uses the audio element and its actual progress. */}
}
function quote(row,meta){
  const line=node('div','','row'),button=node('button',row.start==null?'待核对':time(row.start),'time');
  const icon=uiIcon('play');
  button.prepend(icon);
  if(Number.isFinite(row.start)&&row.end>row.start)playbackRows.push({line,button,icon:icon.querySelector('use'),start:row.start,end:row.end});
  button.disabled=doc.expired || row.start==null;
  button.title='播放此处原话';button.setAttribute('aria-label',row.start==null?'时间待核对':button.title+' '+time(row.start));
  button.onclick=async()=>{try{$('player').currentTime=row.start;await $('player').play();updatePlaybackUI();}catch{msg('录音回放失败，请检查 WAV 文件、输出设备或浏览器权限。');}};
  const content=node('div','','content');content.append(node('div',row.text),node('div',meta,'meta'));line.append(button,content);return line;
}
function renderDoc(){
  clearHighlights();playbackRows=[];
  $('categoryText').textContent=[doc.category||'未分类',doc.nameSource==='temporary'?'临时名称':doc.nameSource==='model'?'模型拟名':''].filter(Boolean).join(' · ');
  $('editMetadata').hidden=!state.host || doc.id==='sample';
  $('name').textContent=doc.name;$('source').textContent=[doc.source,doc.created?new Date(doc.created).toLocaleString():''].filter(Boolean).join(' · ');
  $('segmentCount').textContent=doc.segments.length;
  const url='/api/media/'+doc.id;
  if(doc.expired)waveCache.delete(url);
  setMedia(doc.expired?'':url);
  $('captureInfo').textContent=[doc.processing,doc.processingError&&`原因：${doc.processingError}`,doc.duration && `时长 ${time(doc.duration)}`,doc.peaks && `${doc.computerSound===false?'未录制电脑声音':`电脑声音峰值 ${doc.peaks[0]}`}，${doc.mic?'麦克风':'未启用麦克风'} ${doc.peaks[1]}`,doc.stopReason,doc.expired?'录音已到期':doc.expires?'保存至 '+doc.expires.slice(0,10):'',...(doc.gaps||[]).map(g=>`${g.reason} ${time(g.start)} 至 ${time(g.end)}`)].filter(Boolean).join(' · ');
  $('word').href='/api/word/'+doc.id+'?transcript='+Number($('includeTranscript').checked);
  $('marks').replaceChildren(...(doc.marks||[]).map(t=>quote({start:t,text:'重点'},'')));
  for(const [kind,id] of [['决定','decisions'],['行动项','actions'],['待确认问题','questions']]){
    const items=doc.items.filter(x=>x.kind===kind);
    $(id+'Count').textContent=items.length;
    $(id).replaceChildren(...(items.length?items.map(x=>{
      const source=doc.segments[x.segment];
      const linked=!x.needsReview && x.quote?.trim() && source?.text.includes(x.quote);
      const line=quote({...linked?source:{},text:x.text||x.quote},`负责人 ${x.owner?.trim()||'待确认'}　日期 ${x.date?.trim()||'待确认'}${x.completed?' · 已完成':''}${x.reviewed?' · 已校订':''}${!linked?' · 请核对引用':''}`);
      addEdit(line,x,doc.items.indexOf(x),false);return line;
    }):[node('p',doc.segments.length?'暂无记录':'待导入或生成时间戳转写','muted')]));
  }
  $('quotes').replaceChildren(...doc.segments.map((s,i)=>{const line=quote(s,s.speaker);addEdit(line,s,i,true);return line;}));
  playbackRows.sort((a,b)=>a.start-b.start);updatePlaybackUI();
  options($('speaker'),[...new Set(doc.segments.map(r=>r.speaker))].map(s=>[s,s]));
  const processing=['queued','transcribing','summarizing'].includes(doc.processingStage);
  $('asr').disabled=processing || doc.id==='sample' || !state.providers.asr || !!doc.expired;
  $('llm').disabled=processing || doc.id==='sample' || !state.providers.llm || !doc.segments.length;
  $('asr').textContent=doc.processingStage==='transcribing'?'正在转写…':doc.segments.length?'重新生成转写':'生成时间戳转写';
  $('llm').textContent=doc.processingStage==='summarizing'?'正在提取…':'提取会议纪要';
}
function addEdit(line,x,index,segment){
  if(!state.host || doc.id==='sample')return;
  const id=doc.id,b=node('button','校订');line.append(b);
  b.onclick=()=>{
    $('editText').value=x.text||x.quote;$('editOwner').value=x.owner||'';$('editDate').value=x.date||'';
    $('ownerLabel').hidden=$('dateLabel').hidden=segment;
    const dialog=$('editor');dialog.returnValue='';dialog.onclose=()=>{
      if(dialog.returnValue==='save')void action(()=>api(segment?'correct':'edit',{id,index,original:segment?x.text:JSON.stringify(x),text:$('editText').value,owner:$('editOwner').value,date:$('editDate').value}));
    };dialog.showModal();
  };
  if(segment && x.previous){const undo=node('button','撤销');undo.onclick=()=>action(()=>api('correct',{id,index,original:x.text,text:x.text,undo:true}));line.append(undo);}
}
function meetingOptions(){
  const q=$('search').value.trim().toLowerCase();
  const categories=[...new Set(state.meetings.map(d=>d.category).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  options($('categoryFilter'),[['全部分类','*'],['未分类','-'],...categories.map(c=>[c,'c:'+c])]);
  const filter=$('categoryFilter').value;
  const matches=state.meetings.filter(d=>(d.name+' '+d.created).toLowerCase().includes(q) && (filter==='*' || filter===(d.category?'c:'+d.category:'-')));
  options($('meeting'),matches.map(d=>[d.name,d.id]));
  $('meetingCount').textContent=String(matches.length);
  $('noMatches').hidden=matches.length!==0;
  const list=$('meetingList'), signature=JSON.stringify(matches);
  if(list.dataset.signature!==signature){
    list.dataset.signature=signature;
    list.replaceChildren(...matches.map(d=>{
      const b=node('button','','meeting-entry');
      b.dataset.id=d.id;
      b.append(node('strong',d.name),node('small',d.created?new Date(d.created).toLocaleDateString():d.source));
      b.onclick=()=>selectMeeting(d.id);
      return b;
    }));
  }
  updateSelection();
}
function updateSelection(){
  for(const b of $('meetingList').children)b.setAttribute('aria-current',String(b.dataset.id===selected));
}
let sequence=0;
function recordingControls(){
  if(!state?.host)return;
  const target=state.targets.find(t=>String(t.pid)===$('target').value);
  $('autoRecord').disabled=!state.detect;
  const reason=state.active?'':!state.detect?'请先开启会议检测。':
    !$('mic').checked && !$('computerSound').checked?'请至少选择一种录音来源。':
    !target?(state.targets.length?'请选择会议客户端。':'等待会议窗口…'):
    !state.scanFresh?'正在更新会议窗口…':'';
  $('record').disabled=!!state.active || !!reason;
  $('recordReason').textContent=reason;
  $('recordReason').hidden=!reason;
  const wait=$('waitForCall');
  (wait.closest('details:not(#tools)')||wait).hidden=state.preferences.autoRecord;
  $('arm').disabled=!state.armed && ($('record').disabled || target?.inCall);
  $('arm').textContent=state.armed?'取消等待':'等待入会（两分钟）';
  $('armReason').textContent=state.armed?'正在等待入会…':target?.inCall?'已入会，可直接开始录制。':'';
}
let todos=[],todoRequest=0;
async function loadTodos(){
  const request=++todoRequest;
  try{
    const result=await api('todos');
    if(request!==todoRequest || activeView!=='todos')return;
    if(JSON.stringify(result)===JSON.stringify(todos) && $('todoProject').options.length)return;
    todos=result;
    const choices=values=>[...new Set(values)].sort((a,b)=>a.localeCompare(b)).map(v=>[v,'v:'+v]);
    options($('todoProject'),[['全部项目',''],...choices(todos.map(t=>t.category||'未分类'))]);
    options($('todoOwner'),[['全部负责人',''],...choices(todos.map(t=>t.item.owner?.trim()||'待确认'))]);
    renderTodos();
  }catch(e){if(request===todoRequest)msg(e.message);}
}
function renderTodos(){
  const project=$('todoProject').value,owner=$('todoOwner').value,status=$('todoStatus').value;
  const rows=[];
  for(const t of todos){
    const {item,id,index}=t,category=t.category||'未分类',who=item.owner?.trim()||'待确认';
    if(project && project!=='v:'+category || owner && owner!=='v:'+who ||
        status!=='all' && (status==='done')!==!!item.completed)continue;
    const row=node('li','',item.completed?'todo-entry done':'todo-entry');
    const link=node('button','','todo-link'),toggle=node('button',item.completed?'重新打开':'完成','todo-toggle');
    const source=t.start===null?'原话待核对':t.expired?'查看原话 · 录音已到期':'回听 '+time(t.start);
    const origin=node('span',`${t.name} · ${source}`,'todo-source');
    origin.prepend(uiIcon(t.expired||t.start===null?'notebook-text':'play'));
    link.append(node('strong',item.text||item.quote),node('span',`${category}　负责人 ${who}　期限 ${item.date?.trim()||'待确认'}`,'meta'),origin);
    link.onclick=()=>openTodo(t);
    toggle.setAttribute('aria-label',`${toggle.textContent} ${item.text||item.quote}`);
    toggle.prepend(uiIcon(item.completed?'rotate-ccw':'circle-check'));
    toggle.onclick=async()=>{
      toggle.disabled=true;
      try{await api('todos',{id,index,original:JSON.stringify(item),completed:!item.completed});msg('');}
      catch(e){msg(e.message);}
      finally{
        await loadTodos();
        toggle.disabled=false;
        if(activeView==='todos' && document.activeElement===document.body){
          const buttons=$('todoList').querySelectorAll('.todo-toggle');
          (buttons[Math.min(rows.indexOf(row),buttons.length-1)]||$('todoStatus')).focus({preventScroll:true});
        }
      }
    };
    row.append(link,toggle);rows.push(row);
  }
  $('todoCount').textContent=rows.length?`共 ${rows.length} 条`:
    todos.length?'没有符合筛选条件的待办':'暂无待办，会议纪要中的行动项会显示在这里。';
  $('todoList').replaceChildren(...rows);
}
async function openTodo(t){
  try{
    msg('');
    if(!await loadDoc(t.id) || activeView!=='todos')return;
    const item=doc.items[t.index],segment=doc.segments[item?.segment];
    if(JSON.stringify(item)!==JSON.stringify(t.item) || (t.start!==null && (segment?.start!==t.start || !segment.text.includes(item.quote)))){
      msg('待办已更新，请重新选择。');return loadTodos();
    }
    showView('minutes');$('backToTodos').hidden=false;
    document.querySelector(`.document-links [aria-controls="${t.start===null?'overview':'playback'}"]`).click();
    if(t.start===null){msg('原话位置待核对，已打开原会议。');return;}
    const line=$('quotes').children[item.segment];
    line.tabIndex=-1;line.focus({preventScroll:true});line.scrollIntoView({block:'center'});
    if(!doc.expired)line.querySelector('.time').click();
  }catch(e){msg(e.message);}
}
for(const id of ['todoProject','todoOwner','todoStatus'])$(id).onchange=renderTodos;
$('resetTodos').onclick=()=>{
  $('todoProject').value=$('todoOwner').value='';$('todoStatus').value='open';renderTodos();
};
$('todosHome').onclick=$('todosTab').onclick=()=>{$('resetTodos').click();viewScroll.todos=0;showView('todos');};
$('exitTodos').onclick=()=>showView(desktop?'home':'minutes');
if(!desktop)$('exitTodos').ariaLabel='返回会议记录';
$('backToTodos').onclick=()=>showView('todos');
function selectMeeting(id){
  $('backToTodos').hidden=true;
  const changed=selected!==id;
  showView('minutes');
  if(changed && desktop)document.querySelector('.main-column').scrollTop=0;
  void action(()=>loadDoc(id));
}
async function loadDoc(id){
  if(!id)return;
  const seq=++sequence;const result=await api('meeting/'+id);if(seq!==sequence)return;
  doc=result;selected=id;$('meeting').value=id;renderDoc();updateSelection();
  return true;
}
async function refresh(force=false){
  if(loading)return;loading=true;
  try{
    const s=await api('state'),prev=state;state=s;
    $('gate').hidden=true;$('workspace').hidden=false;$('connection').textContent=s.host?'Windows 主机':'已配对 · 同步中';$('connection').parentElement.dataset.online='true';
    for(const el of document.querySelectorAll('.host'))el.hidden=!s.host;
    $('live').hidden=!s.active;$('stop').hidden=!s.host;$('mark').hidden=!s.host;
    if(s.active){
      const a=s.active,elapsed=Math.max(0,(Date.now()-a.started)/1000);
      const identity=`${a.started}:${a.app}`;
      if(identity!==levelIdentity){levelIdentity=identity;levelHistory=[];}
      if(a.ready&&!a.paused&&!a.stopping&&a.levels?.length===2)levelHistory.push(a.levels);
      if(levelHistory.length>120)levelHistory.shift();
      drawLevels();
      const clock=$('liveClock');if(clock)clock.textContent=time(elapsed);
      $('liveText').textContent=`${a.stopping?'正在停止':a.paused?'已暂停':a.ready?'录音中':'正在启动'} · 电脑声音 ${a.computerSound?(a.levels[0]?'有输入':'静音'):'未录制'} · 麦克风 ${a.mic||a.fixture?(a.levels[1]?'有输入':'静音'):'未启用'}`;
      $('pause').textContent=a.paused?'继续':'暂停';
    }else{
      levelIdentity='';levelHistory=[];
      const clock=$('liveClock');if(clock)clock.textContent='0:00';
    }
    if(s.host && window.chrome?.webview)window.chrome.webview.postMessage(s.active?(s.active.paused?'paused:':'recording:')+s.active.started:'idle');
    if(prev?.active && !s.active && s.meetings[0]?.id!==prev.meetings[0]?.id)selected=s.meetings[0].id;
    if(s.notice!==prev?.notice && s.notice)msg(s.notice);
    meetingOptions();
    if(s.host)recentMeetings(s.meetings);
    $('detect').checked=s.detect;
    $('mic').checked=s.preferences?.mic!==false;
    $('computerSound').checked=s.preferences?.computerSound!==false;
    options($('target'),s.targets.length?[...(s.targets.length>1?[["请选择会议客户端",""]]:[]),...s.targets.map(t=>[t.app+(t.inCall?' · 会议中':''),String(t.pid)])]:[['尚未发现会议窗口','']]);
    const preferred=s.preferences?.target;
    const preferredTarget=s.targets.find(t=>preferred && t.pid===preferred.pid && t.birth===preferred.birth);
    if(s.targets.length===1){
      $('target').value=String(s.targets[0].pid);
    }else if(preferredTarget){
      $('target').value=String(preferredTarget.pid);
    }else if(s.targets.length!==1){
      $('target').value='';
    }
    $('autoRecord').checked=s.preferences.autoRecord;
    $('autoCloud').checked=!!s.preferences.autoCloud;
    recordingControls();$('demo').disabled=!!s.active;
    $('lan').textContent=s.lan||(window.chrome?.webview?'本次仅本机访问。请在设置的“手机连接”中启用。':'本次仅本机访问。手机连接请使用 Start-Phone.cmd。');$('pairCode').disabled=!s.lan;
    $('modelState').textContent=`ASR ${s.providers.asr?'已配置':'未配置'} · 纪要模型 ${s.providers.llm?'已配置':'未配置'}`;
    $('cloudState').textContent=s.providers.feishu?' 已配置':' 飞书凭据未配置';
    if(s.host && JSON.stringify(prev?.devices)!==JSON.stringify(s.devices)){
      $('devices').replaceChildren(...s.devices.map(d=>{const row=node('div','','row'),btn=node('button','撤销');btn.onclick=()=>action(()=>api('revoke',{id:d.id}));row.append(node('span',d.label),btn);return row;}));
    }
    if(activeView==='todos'){
      if(force || prev?.recordsRev!==s.recordsRev)await loadTodos();
    }else if(force || !doc || prev?.rev!==s.rev)await loadDoc(selected||s.meetings[0]?.id);
  }catch(e){
    $('connection').textContent='未连接';
    $('connection').parentElement.dataset.online='false';
    if(e.status===401){$('workspace').hidden=true;$('gate').hidden=false;$('pairForm').hidden=location.protocol!=='https:';$('gateHint').textContent=e.message;doc=null;}
    else msg(e.message);
  }finally{loading=false;}
}
async function action(fn){
  if(busy)return;busy=true;
  try{msg('');const r=await fn();if(r?.id && (!desktop || activeView==='minutes'))selected=r.id;await refresh(true);}
  catch(e){msg(e.message);}finally{busy=false;}
}
function submit(id,fn){$(id).onsubmit=e=>{e.preventDefault();const data=new FormData(e.target);void action(()=>fn(data));};}
$('recordTab').onclick=()=>{if(desktop){showView('tools');return;}$('tools').open=true;$('tools').querySelector('summary').focus();$('tools').scrollIntoView({block:'start'});};
$('meeting').onchange=()=>selectMeeting($('meeting').value);
$('phoneTab').onclick=()=>settingsSection('phone');
$('modelsTab').onclick=()=>settingsSection('models');
$('settingsTab').onclick=()=>showView(activeView==='settings'?previousView:'settings');
$('exitSettings').onclick=()=>showView(previousView);
if(desktop || location.protocol==='http:'){
  const home=$('homeTab');
  home.href='#home';
  home.setAttribute('aria-label','会记首页');
  home.title='返回会议首页';
  home.onclick=e=>{e.preventDefault();showView('home');};
}
function openTools(mode){
  if(desktop){showView('tools');$('toolsView').dataset.mode=mode;}
  else{showView('minutes');$('recordTab').click();}
  if(mode==='import')$('upload').querySelector('[name=name]').focus();
}
$('startHome').onclick=()=>openTools('record');
$('importHome').onclick=()=>openTools('import');
$('allMeetings').onclick=()=>showView('minutes');
$('minutesTab').onclick=()=>showView('minutes');
if(desktop){
  initTools();document.body.dataset.view='home';
  $('homeView').hidden=false;$('minutesView').hidden=true;
  $('recordTab').onclick=()=>{delete $('toolsView').dataset.mode;showView('tools');};
}
$('detect').onchange=()=>action(()=>api('detect',{enabled:$('detect').checked}));
$('autoRecord').onchange=()=>action(()=>api('settings',{autoRecord:$('autoRecord').checked}));
if(desktop)$('autoCloud').onchange=()=>action(()=>api('settings',{autoCloud:$('autoCloud').checked}));
$('target').onchange=()=>action(async()=>{
  const t=state.targets.find(x=>String(x.pid)===$('target').value);
  await api('settings',{target:t?{pid:t.pid,birth:t.birth}:null});
  recordingControls();
});
const saveCapturePreferences=()=>api('settings',{mic:$('mic').checked,computerSound:$('computerSound').checked});
$('mic').onchange=()=>action(saveCapturePreferences);
$('computerSound').onchange=()=>action(saveCapturePreferences);
$('record').onclick=()=>action(()=>{const t=state.targets.find(x=>String(x.pid)===$('target').value);return api('start',{...t,manualConfirmed:!!t&&!t.inCall,mic:$('mic').checked,computerSound:$('computerSound').checked,autoCloud:$('autoCloud').checked});});
$('mark').onclick=()=>action(()=>api('mark',{}));
$('arm').onclick=()=>action(()=>{const t=state.targets.find(x=>String(x.pid)===$('target').value);return api('arm',{...t,cancel:state.armed,consent:true,mic:$('mic').checked,computerSound:$('computerSound').checked,autoCloud:$('autoCloud').checked});});
$('pause').onclick=()=>action(()=>api('pause',{paused:!state.active.paused}));
$('mini').onclick=()=>window.chrome?.webview?window.chrome.webview.postMessage('mini'):action(()=>api('mini',{}));
$('includeTranscript').onchange=()=>{
  if(doc)$('word').href='/api/word/'+doc.id+'?transcript='+Number($('includeTranscript').checked);
};
if(window.chrome?.webview)$('word').onclick=e=>{
  e.preventDefault();
  const url=new URL($('word').href);
  window.chrome.webview.postMessage(url.pathname+url.search);
};
$('categoryFilter').onchange=$('search').oninput=()=>{meetingOptions();if($('meeting').value)void loadDoc($('meeting').value);};
$('editMetadata').onclick=()=>{
  const {id,name,category=''}=doc,dialog=$('metadataDialog');
  $('metadataName').value=name;$('metadataCategory').value=category;
  $('categoryNames').replaceChildren(...[...new Set(state.meetings.map(d=>d.category).filter(Boolean))].map(c=>new Option(c,c)));
  dialog.returnValue='';dialog.onclose=()=>{
    if(dialog.returnValue==='save')void action(()=>api('metadata',{id,name:$('metadataName').value,category:$('metadataCategory').value,originalName:name,originalCategory:category}));
  };
  dialog.showModal();
};
$('copyText').onclick=()=>navigator.clipboard.writeText([doc.name,...doc.items.map(x=>`${x.kind}　${x.text||x.quote}　${x.owner}　${x.date}`)].join('\n')).catch(()=>msg('复制失败，请检查剪贴板权限'));
bindPlayback();
$('copyExportPath').onclick=()=>navigator.clipboard.writeText(exportedPath).then(()=>msg('保存路径已复制')).catch(()=>msg('复制失败，请检查剪贴板权限'));
$('openExportFolder').onclick=()=>{if(exportedPath)window.chrome?.webview?.postMessage('open-folder:'+exportedPath);};
if(window.chrome?.webview)window.chrome.webview.addEventListener('message',event=>{
  const message=String(event.data||'');
  if(message.startsWith('folder-result:')){
    const payload=message.slice('folder-result:'.length),separator=payload.indexOf(':');
    const kind=separator<0?'':payload.slice(0,separator),selectedPath=separator<0?'':payload.slice(separator+1);
    if(!selectedPath)return;
    const settingsPayload=kind==='recording'?{recordingDir:selectedPath,documentDir:$('documentDir').value}:{recordingDir:$('recordingDir').value,documentDir:selectedPath};
    void action(async()=>{await api('settings',settingsPayload);await loadStorage();msg('保存目录已更新');});
  }else if(message.startsWith('exported:')){
    exportedPath=message.slice('exported:'.length);
    $('exportStatus').hidden=false;$('exportStatus').textContent='文稿已保存：'+exportedPath;
    $('exportActions').hidden=false;
  }
});
submit('retention',f=>api('retention',{id:doc.id,days:Number(f.get('days'))}));
$('demo').onclick=()=>action(()=>api('start',{demo:true,consent:true}));
$('stop').onclick=()=>api('stop',{}).then(()=>refresh(true)).catch(e=>msg(e.message));
submit('upload',async f=>{const sub=f.get('sub');if(sub?.size>3000000)throw Error('字幕超过 3 MB');f.delete('sub');if(sub?.size)f.set('transcript',await sub.text());const result=await api('import',f);if(desktop){$('upload').reset();msg('会议已导入，可在会议列表中查看。');}return result;});
submit('cloud',f=>api('cloud',{minute:f.get('minute'),consent:true}));
submit('pairForm',f=>api('pair',Object.fromEntries(f)));
submit('mapping',f=>api('map',{...Object.fromEntries(f),id:doc.id}));
function canReplaceTranscript(){
  return !doc.segments.some(s=>s.previous) && !doc.speakersEdited || confirm('替换转写会覆盖已校订的原话或说话人，仍要替换吗？');
}
submit('subs',async f=>{
  if(!canReplaceTranscript())return;
  return api('subtitles',{id:doc.id,consent:true,text:await f.get('file').text()});
});
for(const kind of ['asr','llm'])$(kind).onclick=()=>action(()=>{
  if(kind==='asr' && !canReplaceTranscript())return;
  return api(kind,{id:doc.id,consent:true});
});
$('pairCode').onclick=()=>action(async()=>{$('code').textContent=(await api('code',{})).code;setTimeout(()=>{$('code').textContent='';},120000);});
(async()=>{const token=location.hash.slice(1);if(token && !['overview','playback'].includes(token)){history.replaceState(null,'','/');try{await api('login',{token});}catch(e){msg(e.message);}}await refresh();setInterval(refresh,1500);})();
