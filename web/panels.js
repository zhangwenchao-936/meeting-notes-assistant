'use strict';
const panelQuery=new URLSearchParams(location.search);
const desktop=!!window.chrome?.webview;
if(desktop)document.body.classList.add('native-main');
let activeView=desktop?'home':'minutes',shownLan,networkSelect,phoneReady;
const viewScroll={home:0,minutes:0,todos:0,tools:0,settings:0};
let modelsReady=false,previousView='home';
function uiIcon(name){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),use=document.createElementNS(ns,'use');
  svg.setAttribute('class','icon');svg.setAttribute('aria-hidden','true');
  use.setAttribute('href','#i-'+name);svg.append(use);
  return svg;
}
function setupReader(){
  const library=$('library'),shell=library.parentElement,drawer=$('libraryDialog');
  const compact=matchMedia('(max-width: 760px)'),toggle=$('libraryButton');
  const links=document.querySelector('.document-links');
  for(const el of document.querySelectorAll('[data-icon]'))el.prepend(uiIcon(el.dataset.icon));
  function syncLayout(){
    if(!compact.matches && drawer.open)drawer.close();
    if(!drawer.open && library.parentElement!==shell)shell.prepend(library);
    const expanded=compact.matches?drawer.open:!shell.classList.contains('collapsed');
    toggle.setAttribute('aria-expanded',String(expanded));
    toggle.title=toggle.ariaLabel=expanded?'收起会议列表':'打开会议列表';
  }
  toggle.onclick=()=>{
    if(compact.matches){
      drawer.append(library);drawer.showModal();$('closeLibrary').focus();
    }else shell.classList.toggle('collapsed');
    syncLayout();
  };
  $('closeLibrary').onclick=()=>drawer.close();
  drawer.onclose=syncLayout;
  drawer.onclick=e=>{if(e.target===drawer)drawer.close();};
  library.addEventListener('click',e=>{
    if(!e.target.closest('.meeting-entry,.view-nav button'))return;
    if(drawer.open)drawer.close();
    if(e.target.closest('.meeting-entry'))document.querySelector('.main-column').scrollTop=0;
  },true);
  compact.addEventListener('change',syncLayout);
  syncLayout();
  // A pairing can be revoked while its modal list is outside the workspace.
  new MutationObserver(()=>{
    if($('workspace').hidden){
      if(drawer.open)drawer.close();
      for(const dialog of document.querySelectorAll('dialog[open]'))dialog.close('cancel');
    }
  }).observe($('workspace'),{attributes:true,attributeFilter:['hidden']});
  $('dismissNotice').onclick=()=>msg('');
  $('clearFilters').onclick=()=>{
    $('search').value='';$('categoryFilter').value='*';meetingOptions();$('search').focus();
  };
  function section(name){
    for(const link of links.querySelectorAll('a')){
      const id=link.getAttribute('aria-controls'),current=id===name;
      $(id).hidden=!current;
      if(current)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');
    }
  }
  links.addEventListener('click',e=>{
    const link=e.target.closest('a');
    if(!link)return;
    e.preventDefault();section(link.getAttribute('aria-controls'));
    const column=document.querySelector('.main-column');
    if(column.scrollTop>0)column.scrollTop=0;
  });
  if(location.hash==='#playback')section('playback');
}
document.addEventListener('DOMContentLoaded',setupReader,{once:true});
function showView(name){
  if(!Object.hasOwn(viewScroll,name) || !state?.host)return;
  if(activeView!==name){
    const column=document.querySelector('.main-column');
    if(activeView==='minutes')$('player').pause();
    viewScroll[activeView]=column.scrollTop;
    $(activeView+'View').hidden=true;
    if(name==='settings')previousView=activeView;
    activeView=name;document.body.dataset.view=name;
    $(name+'View').hidden=false;
    for(const [key,tab] of [['home','homeTab'],['minutes','minutesTab'],['todos','todosTab'],['tools','recordTab'],['settings','settingsTab']]){
      if(key===name)$(tab).setAttribute('aria-current','page');else $(tab).removeAttribute('aria-current');
    }
    column.scrollTop=viewScroll[name];
  }
  if(name==='settings')settingsSection('models');
  if(name==='todos')void loadTodos();
}
function settingsSection(name){
  const phone=name==='phone';
  $('phoneView').hidden=!phone;$('modelPage').hidden=phone;
  $('phoneTab').setAttribute('aria-pressed',String(phone));$('modelsTab').setAttribute('aria-pressed',String(!phone));
  if(phone && !phoneReady)phoneReady=initPhone(state).catch(()=>{phoneReady=null;msg('手机连接加载失败，请再次点击重试');});
  if(!phone && !modelsReady)Promise.all([loadModels(),loadStorage()]).catch(e=>msg(e.message));
}
async function loadModels(){
  const cfg=await api('providers');
  $('modelForms').replaceChildren();
  for(const [kind,title] of [['asr','语音转写'],['llm','纪要模型']]){
    const service=cfg[kind],detail=node('details'),summary=node('summary');
    summary.append(node('strong',title),node('span',service.model?'已配置':'未配置','meta'));
    const form=node('form');form.id=kind+'Config';form.autocomplete='off';
    for(const [name,label,type] of [['base','服务地址','url'],['model','模型名称','text'],['key','服务密钥','password']]){
      const row=node('label',label),input=node('input');input.name=name;input.type=type;
      if(name==='key'){input.autocomplete='new-password';input.placeholder=service.hasKey?'已保存，留空沿用':'可选';}
      else input.value=service[name];
      row.append(input);form.append(row);
      if(name==='base'){
        const hint=node('p',null,'record-hint');hint.setAttribute('role','status');hint.hidden=true;
        const update=()=>{
          let text='';
          try{
            const url=new URL(input.value.trim());
            if(url.protocol==='http:' && !['localhost','127.0.0.1','[::1]'].includes(url.hostname))
              text='该地址使用明文 HTTP，同一网络中的其他设备可能看到传输内容，请仅在可信网络中使用。';
          }catch{}
          hint.textContent=text;hint.hidden=!text;
        };
        input.addEventListener('input',update);update();
        form.append(hint);
      }
    }
    const clear=node('label',null,'check'),box=node('input');
    box.type='checkbox';box.name='clearKey';clear.append(box,document.createTextNode('清除已保存的密钥'));
    if(service.hasKey)form.append(clear);
    form.append(node('button','保存'));detail.append(summary,form);$('modelForms').append(detail);
    form.onsubmit=e=>{e.preventDefault();void action(async()=>{
      const values=Object.fromEntries(new FormData(form));
      await api('providers',{kind,...values,clearKey:box.checked});
      form.elements.key.value='';await loadModels();msg(title+'设置已保存');
    });};
  }
  modelsReady=true;
}
async function loadStorage(){
  const result=await api('settings');
  for(const [kind,id,stateId] of [['recording','recordingDir','recordingDirState'],['documents','documentDir','documentDirState']]){
    $(id).value=result[kind].path;
    $(stateId).textContent=result[kind].writable?'当前目录可写':'当前目录不可写：'+(result[kind].error||'请重新选择');
    $(stateId).dataset.invalid=String(!result[kind].writable);
  }
  $('chooseRecordingDir').hidden=!desktop;
  $('chooseDocumentDir').hidden=!desktop;
}
function recentMeetings(meetings){
  const list=$('recentMeetings'),items=meetings.slice(0,5),signature=JSON.stringify(items);
  if(list.dataset.signature===signature)return;
  list.dataset.signature=signature;
  list.replaceChildren(...items.map(d=>{
    const button=node('button',null,'recent-row');
    const words=node('span');words.append(node('strong',d.name),node('small',d.source));
    button.append(uiIcon('audio-lines'),words,node('span',d.created?new Date(d.created).toLocaleDateString():'示例','meta'),uiIcon('chevron-right'));
    button.onclick=()=>selectMeeting(d.id);return button;
  }));
}
function setLan(address){
  const copy=$('copyAddress');
  $('address').value=address;
  copy.disabled=!address;$('exportCert').disabled=!address;
  $('offlinePhone').disabled=!address;
  $('qr').hidden=!address;
  if(!address)return;
  const qr=qrcode(0,'M');
  qr.addData(address);qr.make();
  const size=qr.getModuleCount(),scale=6,margin=4;
  const canvas=$('qr');canvas.width=canvas.height=(size+2*margin)*scale;
  const ctx=canvas.getContext('2d');
  ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#111';
  for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(qr.isDark(y,x))ctx.fillRect((x+margin)*scale,(y+margin)*scale,scale,scale);
}
async function switchPhone(ip){
  networkSelect.disabled=true;
  try{
    const result=await api('network',{ip});
    networkSelect.value=ip;
    shownLan=result.lan;setLan(result.lan);$('code').textContent='';
    $('pairCode').disabled=!result.lan;
    msg(result.lan?'':'手机连接已关闭');
  }catch(e){msg(e.message);networkSelect.value=shownLan?new URL(shownLan).hostname:'';}
  finally{networkSelect.disabled=false;}
}
function initTools(){
    $('chooseRecordingDir').onclick=()=>window.chrome.webview.postMessage('choose-folder:recording');
    $('chooseDocumentDir').onclick=()=>window.chrome.webview.postMessage('choose-folder:documents');
    const page=$('toolsView');
    const tools=$('tools'),columns=tools.querySelector('.columns'),extra=Array.from(tools.children).filter(x=>x.tagName==='SECTION');
    const head=node('header','','utility-header');head.append(node('h1','录音与导入'));
    $('modelOptions').append(node('p','转写会发送录音，提取纪要会发送转写文本。所配置的服务可能计费。','meta'),$('autoCloud').closest('label'));
    $('modelState').hidden=true;
    page.append(head,columns);
    for(const sec of extra){const detail=node('details'),title=sec.querySelector('h3');detail.append(node('summary',title.textContent));title.remove();detail.append(sec);page.append(detail);}
}
async function initPhone(s){
  const page=$('phoneView');
  page.innerHTML='<p class="meta">手机与电脑连接同一局域网，在 Safari 扫码或输入地址。</p>'+
    '<div class="scan-area"><canvas id="qr" role="img" aria-label="手机连接二维码" hidden></canvas></div>'+
    '<label>HTTPS 配对地址<div class="address-row"><input id="address" readonly><button id="copyAddress">复制地址</button></div></label>'+
    '<div class="phone-pair"><h2>设备配对</h2><p>在手机打开链接后，输入主机生成的两分钟配对码。</p></div>'+
    '<details id="trustHelp"><summary>首次连接与证书信任</summary><p>通过可信渠道把本机公开证书发送到自己的 iPhone，安装描述文件，在「设置 › 通用 › 关于本机 › 证书信任设置」启用该证书，再打开上方链接。</p><button id="exportCert">导出公开证书</button></details>'+
    '<details id="networkHelp"><summary>局域网与已配对设备</summary><label>本机网络<select id="network"></select></label><button id="offlinePhone">关闭手机连接</button></details>';
  page.querySelector('.phone-pair').append($('pairCode'),$('code'));
  $('networkHelp').append($('devices'));
  networkSelect=$('network');
  networkSelect.add(new Option('选择局域网',''));
  for(const entry of panelQuery.getAll('nic')){
    const [ip,...name]=entry.split(' ');
    networkSelect.add(new Option(name.join(' ')+' · '+ip,ip));
  }
  networkSelect.onchange=()=>switchPhone(networkSelect.value);
  $('offlinePhone').onclick=()=>switchPhone('');
  $('copyAddress').onclick=async()=>{try{await navigator.clipboard.writeText($('address').value);msg('地址已复制');}catch{$('address').select();msg('请按 Ctrl+C 复制所选地址');}};
  $('exportCert').onclick=()=>window.chrome.webview.postMessage('cert:'+new URL($('address').value).hostname);
  await new Promise((ok,no)=>{const js=document.createElement('script');js.src='/qrcode.js';js.onload=ok;js.onerror=no;document.head.append(js);});
  shownLan=s.lan;setLan(s.lan);
  if(s.lan)networkSelect.value=new URL(s.lan).hostname;
  else if(networkSelect.options.length>1)await switchPhone(networkSelect.options[1].value);
  else msg('未找到局域网 IPv4。请连接 Wi-Fi 或以太网后重新打开手机连接。');
}
