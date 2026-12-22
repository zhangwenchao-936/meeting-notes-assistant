import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

// Preserve the extraction identity when a reviewer changes the displayed fields.
export const itemDetail=x=>x.originalDetail??JSON.stringify([x.text||'',x.owner||'',x.date||'']);
const evidence=x=>(x.quote||'').trim().replace(/^(?:行动项|待办|Action)\s*[:：]\s*/i,'').replace(/[。；;.!！]+$/,'').trim();

// The local extractor uses the full sentence, while a model can quote just
// the action. Never transfer a completion flag to an arbitrary child task.
function matchClauses(groups){
  const prior=groups.filter(g=>g.prior.length && !g.fresh.size);
  const fresh=groups.filter(g=>g.fresh.size && !g.prior.length);
  const related=(a,b)=>a.quote && b.quote && (a.quote.includes(b.quote)||b.quote.includes(a.quote));
  for(const a of prior){
    const matches=fresh.filter(b=>related(a,b));
    if(matches.length>1 && matches.every(b=>a.quote.includes(b.quote))){
      // Keep the unit of work the user already edited or tracked. Only
      // replace an untouched draft with the more specific sub-tasks.
      if(a.prior.some(x=>x.reviewed || Object.hasOwn(x,'completed'))){
        for(const b of matches)b.fresh.clear();
      }else a.prior=[];
    }else if(matches.length===1){
      const b=matches[0],sources=prior.filter(g=>related(g,b));
      if(sources.length===1){
        a.fresh=b.fresh;
        b.fresh=new Map();
      }else if(sources.every(g=>b.quote.includes(g.quote)))b.fresh.clear();
    }
  }
}
export function reconcile(d, rows, items) {
  const byStart=new Map(),byText=new Map();
  const seen=new Set(),repeated=new Set();
  for(const {text} of d.segments){
    if(seen.has(text))repeated.add(text);
    seen.add(text);
  }
  for(const [index,row] of rows.entries()){
    if(!byStart.has(row.start))byStart.set(row.start,[]);
    byStart.get(row.start).push(index);
    byText.set(row.text,byText.has(row.text)?-1:index);
  }
  const groups=new Map(),actions=new Map(),kept=[];
  function group(x){
    const quote=evidence(x),key=JSON.stringify([x.segment,x.kind,quote]);
    if(!groups.has(key)){
      const entry={quote,prior:[],fresh:new Map()};
      groups.set(key,entry);
      if(x.kind==='行动项'){
        if(!actions.has(x.segment))actions.set(x.segment,[]);
        actions.get(x.segment).push(entry);
      }
    }
    return groups.get(key);
  }
  for(const x of items)group(x).fresh.set(itemDetail(x),x);
  for(const old of d.items){
    if(old.kind!=='行动项' && !old.reviewed)continue;
    const anchor=d.segments[old.segment],start=anchor?.start??old.sourceStart;
    const matches=(byStart.get(start)||[]).filter(i=>rows[i].text.includes(old.quote));
    let index=matches.length===1?matches[0]:-1;
    if(rows===d.segments && anchor?.text.includes(old.quote))index=old.segment;
    else if(index<0 && anchor?.text.includes(old.quote) && !repeated.has(anchor.text) && byText.get(anchor.text)>=0)index=byText.get(anchor.text);
    if(index<0){
      kept.push({...old,sourceStart:start,segment:-1,needsReview:true});
      continue;
    }
    const {sourceStart,needsReview,...rest}=old;
    const linked={...rest,segment:index};
    const {prior}=group(linked);
    const duplicate=prior.find(x=>itemDetail(x)===itemDetail(linked) &&
      (!x.reviewed || !linked.reviewed || (x.text===linked.text && x.owner===linked.owner && x.date===linked.date)));
    if(!duplicate)prior.push(linked);
    else{
      const completed=duplicate.completed??linked.completed;
      if(linked.reviewed && !duplicate.reviewed)Object.assign(duplicate,linked);
      if(completed!==undefined)duplicate.completed=completed;
    }
  }
  for(const parts of actions.values())if(parts.length>1)matchClauses(parts);
  // Consume at most one matching extraction per prior item, even on a shared segment.
  const merged=[];
  function combine(old,next){
    if(old.reviewed)return old;
    return Object.hasOwn(old,'completed')?{...next,completed:old.completed}:next;
  }
  for(const {prior,fresh} of groups.values()){
    // Match unchanged siblings first. Old reviewed records predate originalDetail.
    const shared=prior.length>1 || fresh.size>1;
    const unmatched=[];
    for(const old of prior){
      const key=itemDetail(old);
      const next=fresh.get(key);
      if(!next){unmatched.push(old);continue;}
      fresh.delete(key);
      merged.push(combine(old,next));
    }
    if(shared){
      // An unassigned full-line draft can also have exactly the same quote as
      // two distinct owner-specific tasks. It is not a third assignment.
      const generic=x=>!x.reviewed && !Object.hasOwn(x,'completed') && !x.text && (!x.owner || x.owner==='待确认');
      if(prior.length>1)for(const [key,x] of fresh)if(generic(x))fresh.delete(key);
      if(prior.length===1 && generic(prior[0]))unmatched.length=0;
    }
    if(unmatched.length===1 && fresh.size===1 && (!shared || unmatched[0].reviewed && !unmatched[0].originalDetail)){
      merged.push(combine(unmatched[0],fresh.values().next().value));
    }else{
      merged.push(...unmatched,...fresh.values());
    }
  }
  d.segments=rows;
  d.items=[...merged,...kept];
}
const xml=s=>String(s??'').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const para=(s,bold=false)=>`<w:p><w:r><w:rPr><w:rFonts w:eastAsia="Microsoft YaHei"/>${bold?'<w:b/>':''}</w:rPr><w:t xml:space="preserve">${xml(s)}</w:t></w:r></w:p>`;
const table=rows=>`<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr><w:tblGrid>${[4200,1600,1600,1200].map(w=>`<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows.map((r,i)=>`<w:tr>${r.map(c=>`<w:tc>${para(c,i===0)}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
export function word(d,withTranscript){
  const at=x=>x?`${Math.floor(x.start/60)}:${String(Math.floor(x.start)%60).padStart(2,'0')}`:'待核对';
  const blocks=[para(d.name,true),para([d.created?.slice(0,10),d.source].filter(Boolean).join(' · '))];
  for(const kind of ['决定','行动项','待确认问题']){
    blocks.push(para(kind,true));
    const entries=d.items.filter(i=>i.kind===kind);
    blocks.push(entries.length?table([['事项','负责人','日期','原话位置'],...entries.map(x=>[x.text||x.quote,x.owner,x.date,at(d.segments[x.segment])])]):para('暂无记录'));
  }
  if(withTranscript)blocks.push(para('逐字稿',true),...d.segments.map(s=>para(`${at(s)}  ${s.speaker}  ${s.text}`)));
  const document=`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${blocks.join('')}<w:sectPr/></w:body></w:document>`;
  return new Promise((resolve,reject)=>{
    const child=spawn('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',fileURLToPath(new URL('./tools/word.ps1',import.meta.url))],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    const parts=[];child.stdout.on('data',p=>parts.push(p));
    child.on('error',reject);child.stdin.on('error',reject);
    child.on('close',code=>code===0?resolve(Buffer.concat(parts)):reject(new Error('Word 导出失败')));
    child.stdin.end(document);
  });
}
