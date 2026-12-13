import {diffWordsWithSpace} from './vendor/diff.mjs';
import {escapeHtml as esc} from './html.js';

import {englishWords as words,writingCount} from './writing-guide.mjs';
const maxLength=24000;
export function revisionChanges(original,current){
  // 标点和空白也按原文保留。相差特别大的两份长文用并排阅读，限制比较用时，避免阻塞整页。
  if(current===original)return {kind:'same'};
  if(original.length>maxLength||current.length>maxLength)return {kind:'long'};
  const changes=diffWordsWithSpace(original,current,{timeout:70,maxEditLength:500});
  if(!changes)return {kind:'long'};
  let add=0,remove=0;
  const html=changes.map(row=>{
    const text=esc(row.value);
    if(row.added){add+=words(row.value);return '<ins>'+text+'</ins>';}
    if(row.removed){remove+=words(row.value);return '<del>'+text+'</del>';}
    return text;
  }).join('');
  return {kind:'change',add,remove,html};
}

export function writingRevision({controls,part,session,title,signal,onAsk,open,guide}){
  const source=controls.querySelector('.written-answer');
  const original=session.result.drafts[part];
  // 修订和答卷分开存，重做时用新轮次。原卷、成绩和提交时的文字不允许被覆盖。
  const key=session.draftKey(part).replace(/\.draft$/,'.revision');
  const rescue='tingye.pending.'+key;
  const stamp=session.result.submittedAt||0;
  let saved=null,failed=false,staged,conflict=false;
  try{saved=localStorage.getItem(key);}catch{failed=true;}
  try{
    const item=JSON.parse(sessionStorage.getItem(rescue));
    if(item?.submitted===stamp&&typeof item.value==='string'&&item.value.length<=maxLength){
      if(item.value!==(saved??original))staged=item;
      else sessionStorage.removeItem(rescue);
    }
  }catch{/* 禁用临时存储时仍可显式保存或下载。 */}
  const widget=document.createElement('div');
  widget.className='revision';
  widget.innerHTML='<div class="rev-switch" role="group" aria-label="切换原稿与修订"><button type="button" data-version="original">交卷原稿</button><button type="button" data-version="edit">我的修订</button><button type="button" data-version="diff">对照改动</button></div>'+
    '<div data-rev-panel="edit"><label><span class="rev-hint">只修改这一版，保留交卷原稿</span><textarea class="written-answer" data-revision maxlength="'+maxLength+'" lang="en" aria-label="我的修订" placeholder="在这里写修改后的英文…" spellcheck="false" autocapitalize="off"></textarea></label>'+
    '<div class="rev-meta"><span data-rev-count></span></div><div data-check-host></div></div>'+
    '<div data-rev-panel="diff"><p class="rev-hint" data-rev-legend></p><div data-diff-text lang="en"></div></div>'+
    '<span class="rev-hint rev-message" role="status" data-rev-state></span>'+
    '<div class="rev-conflict" hidden><p role="alert"></p><blockquote lang="en"></blockquote><div><button type="button" class="quiet" data-keep>保留我的修订</button><button type="button" class="quiet" data-other>使用另一版</button></div></div>'+
    '<div class="rev-actions"><button type="button" data-save-revision class="outline">保存修订</button>'+
    '<button type="button" class="quiet" data-get-revision>导出两版</button>'+
    '<button type="button" class="quiet" data-reset-revision hidden>撤销未保存的修改</button>'+
    (onAsk?'<button type="button" class="quiet" data-ask-revision>问 AI 修订稿</button>':'')+'</div>';
  controls.prepend(widget);
  const q=s=>widget.querySelector(s),edit=q('[data-revision]'),state=q('[data-rev-state]'),box=q('.rev-conflict');
  const panel=q('[data-diff-text]'),hint=q('[data-rev-legend]');
  const initial=saved??original;
  edit.value=staged?.value??initial;
  let remote,changed=Boolean(staged),busy=false,view;
  const setState=message=>{if(state.textContent!==message)state.textContent=message;};
  function fresh(){return !signal.aborted&&widget.isConnected&&session.current();}
  function status(){
    q('[data-rev-count]').textContent=writingCount(edit.value,guide);
    q('[data-save-revision]').disabled=busy||conflict||!changed;
    q('[data-reset-revision]').hidden=busy||conflict||!changed;
    q('[data-ask-revision]')?.toggleAttribute('disabled',!edit.value.trim());
  }
  let mounted=false;
  async function attachChecker(){
    if(mounted)return;
    mounted=true;
    const host=q('[data-check-host]');
    try{
      // 写作考后才加载入口。真正的字典和语法模型由学生主动点击后在隔离线程中运行。
      const {mountWritingCheck}=await import('./writing-check.js');
      if(fresh())await mountWritingCheck({host,edit,signal});
    }catch{
      if(!fresh())return;
      mounted=false;
      host.textContent='校对工具暂时无法载入。可以继续修订并保存。';
    }
  }
  function choose(mode){
    view=mode;
    if(mode==='edit')attachChecker();
    source.hidden=controls.querySelector('[data-wordcount]').hidden=mode!=='original';
    q('.rev-actions').hidden=mode==='original';
    state.hidden=mode==='original';
    for(const item of widget.querySelectorAll('[data-rev-panel]'))item.hidden=item.dataset.revPanel!==mode;
    for(const b of widget.querySelectorAll('[data-version]'))b.setAttribute('aria-pressed',String(b.dataset.version===mode));
    status();
    if(mode!=='diff')return;
    const result=revisionChanges(original,edit.value);
    if(result.kind==='change'){
      hint.textContent='增加 '+result.add+' 词 · 删去 '+result.remove+' 词。下划线标出新增，删除线标出删去。';
      panel.innerHTML=result.html;
    }else{
      hint.textContent=result.kind==='same'?'两版文字相同。':'两版相差较大，分段显示原稿与修订。';
      panel.textContent=result.kind==='same'?original:'交卷原稿\n'+original+'\n\n我的修订\n'+edit.value;
    }
  }
  function stage(){
    try{
      if(!changed){sessionStorage.removeItem(rescue);return;}
      sessionStorage.setItem(rescue,JSON.stringify({submitted:stamp,value:edit.value,base:saved}));
      setState('本标签暂存，离开前请保存');
    }catch{setState('未暂存，请保存或导出');}
  }
  function compare(other){
    remote=other;
    conflict=true;box.hidden=false;
    box.querySelector('[role=alert]').textContent='另一窗口也改了这一版。请对照后选择，交卷原稿不会改变。';
    box.querySelector('blockquote').textContent=other??'另一窗口已清空修订。';
    status();
  }
  async function save(expected=saved){
    if(!changed||busy||!fresh())return;
    const value=edit.value;
    if(value.length>maxLength){setState('篇幅太长，请导出后再缩短。');return;}
    busy=true;status();
    const result=await session.exclusive(()=>{
      if(!fresh())return false;
      const current=localStorage.getItem(key);
      if(current!==expected&&current!==value){compare(current);return false;}
      localStorage.setItem(key,value);
      return localStorage.getItem(key)===value;
    });
    busy=false;
    if(!fresh())return;
    if(result){
      saved=value;changed=edit.value!==saved;
      conflict=false;box.hidden=true;stage();
      if(!changed)setState('修订已保存到本机');
    }else if(!conflict)setState('保存失败，请先导出两版');
    status();
  }
  function accept(value){
    saved=value;changed=conflict=false;box.hidden=true;
    edit.value=value??original;edit.dispatchEvent(new Event('revisionchange'));
    stage();setState('已载入本机修订');
    choose(view);
  }
  edit.addEventListener('input',()=>{
    changed=edit.value!==(saved??original);stage();status();
    if(!changed)setState(saved===null?'与交卷原稿相同':'已保存到本机');
  });
  edit.onkeydown=e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'){
      e.preventDefault();if(!conflict)save();
    }
  };
  for(const b of widget.querySelectorAll('[data-version]'))b.onclick=()=>choose(b.dataset.version);
  q('[data-save-revision]').onclick=()=>save();
  q('[data-reset-revision]').onclick=()=>{
    // 撤销只作用于当前修订编辑器，保留交卷稿和上一次保存的版本。
    if(!fresh()||busy||conflict)return;
    try{
      const current=localStorage.getItem(key);
      if(current!==saved){compare(current);return;}
    }catch{setState('本机存储无法读取，暂未撤销。');return;}
    if(q('[data-reset-revision]').textContent!=='确认撤销'){
      q('[data-reset-revision]').textContent='确认撤销';
      setTimeout(()=>{q('[data-reset-revision]').textContent='撤销未保存的修改';},3500);
      return;
    }
    accept(saved);setState('已撤销未保存的修改');
    q('[data-reset-revision]').textContent='撤销未保存的修改';
  };
  q('[data-keep]').onclick=()=>{
    if(!changed){changed=true;stage();}
    save(remote);
  };
  q('[data-other]').onclick=()=>{
    if(!fresh())return;
    try{
      const latest=localStorage.getItem(key);
      if(latest===remote)accept(remote);else compare(latest);
    }catch{setState('这份修订没有载入，请导出保留你的文字。');}
  };
  window.addEventListener('storage',event=>{
    if((event.key!==key&&event.key!==null)||!fresh()||busy)return;
    try{
      const latest=localStorage.getItem(key);
      if(latest===saved)return;
      if(changed&&edit.value!==latest)compare(latest);
      else accept(latest);
    }catch{setState('本机存储不可用，请导出。');}
  },{signal});
  q('[data-get-revision]').onclick=()=>{
    const content=[title,'交卷原稿',original,'我的修订',edit.value].join('\n\n');
    const url=URL.createObjectURL(new Blob([content],{type:'text/plain;charset=utf-8'}));
    const a=document.createElement('a');
    a.href=url;a.download='听页-'+title.replace(/[\\/:*?"<>|]/g,'-')+'-两版对照.txt';
    widget.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);
  };
  if(onAsk)q('[data-ask-revision]').onclick=()=>{if(fresh())onAsk(edit.value);};
  setState(failed?'浏览器未允许读取修订':staged?'已恢复本标签未保存的文字':saved!==null?'已保存到本机':'');
  if(staged&&staged.base!==saved)compare(saved);
  choose(open||staged?'edit':'original');
  return ()=>changed;
}
