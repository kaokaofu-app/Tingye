import {escapeHtml as escape} from './html.js';
import {formatTime} from './player.js';

// 每句独立暂存。只写比较所需的旧笔记和输入文字，不复制课程、用户设置或问答。
// 草稿随浏览器标签页存在，不属于本机的正式学习记录，也不进入迁移包。
const draftKey=(lesson,line)=>'tingye.note-draft.v1.'+JSON.stringify([lesson.id,line.id]);
const noteLimit=4000;
function validText(text){return typeof text==='string'&&text.length<=noteLimit;}

// 每次打开固定到当时的课与原句。另一页移动播放位置、换题或保存，都不改变本次编辑的目标。
export function lineNotes({openModal,closeModal,toast,read,flush,storageKey,current}){
  const unprotected=new Map();
  function warnBeforeLeaving(event){
    event.preventDefault();
    event.returnValue=true;
  }
  function draft(key){
    if(unprotected.has(key))return unprotected.get(key);
    try{
      const raw=sessionStorage.getItem(key);
      if(!raw||raw.length>noteLimit*12+64)return;
      const item=JSON.parse(raw);
      if(validText(item?.prior)&&validText(item.value)&&item.prior!==item.value)return item;
    }catch{ /* 禁用储存或单句草稿损坏时，仍能查看正式笔记和其他草稿。 */ }
  }
  function remember(key,item){
    const wasAtRisk=unprotected.size>0;
    try{
      if(item)sessionStorage.setItem(key,JSON.stringify(item));
      else sessionStorage.removeItem(key);
      unprotected.delete(key);
    }catch{
      if(item)unprotected.set(key,item);
      else unprotected.delete(key);
    }
    // 只有存在仅驻留在内存里的改动时才拦截离开。普通查看、暂存、保存后不打扰。
    if(!wasAtRisk&&unprotected.size)window.addEventListener('beforeunload',warnBeforeLeaving);
    if(wasAtRisk&&!unprotected.size)window.removeEventListener('beforeunload',warnBeforeLeaving);
  }
  function edit(lesson,index) {
    const sentence=lesson?.sentences[index];
    if(!sentence)return;
    const notes=read(lesson),id=sentence.id;
    const key=draftKey(lesson,sentence),copy=draft(key);
    let prior=copy?.prior??notes[id]??'';
    const pending=lesson.sentences.flatMap((line,i)=>{
      const item=i!==index&&draft(draftKey(lesson,line));
      if(!item)return [];
      const text=item.value.trim()||'待清空这句笔记';
      const preview=text.length>84?text.slice(0,84)+'…':text;
      return ['<button type="button" class="evidence-btn" data-note-draft="'+i+'"><span class="evidence-time">'+formatTime(line.start)+'</span><span class="dialog-copy">'+escape(preview)+'</span></button>'];
    });
    const entries=lesson.sentences.flatMap((line,i)=>notes[line.id]&&(i!==index||!copy)
      ? ['<button type="button" class="evidence-btn" data-act="note-line" data-line="'+i+'"><span class="evidence-time">'+formatTime(line.start)+'</span><span class="dialog-copy">'+escape(notes[line.id])+'</span></button>'] : []);
    openModal('notes','原文笔记', '<form id="note-form" data-line="'+index+'"><p lang="en" class="dialog-copy">'+escape(sentence.en)+'</p>'+
      '<label class="field">'+formatTime(sentence.start)+' · 这一句的笔记<textarea id="line-note" autocomplete="off" maxlength="'+noteLimit+'" aria-describedby="note-state"></textarea></label>'+
      '<p class="dialog-copy" role="status" id="note-state" hidden></p><div data-note-feedback hidden></div>'+
      '<div class="dialog-actions"><button class="quiet" data-note-reset type="button" hidden>撤销修改</button><button class="primary" type="submit">保存笔记</button></div></form>'+
      (pending.length?'<h3>本课待保存</h3><div class="evidence-buttons">'+pending.join('')+'</div>':'')+
      (entries.length?'<h3>本课笔记</h3><div class="evidence-buttons">'+entries.join('')+'</div>':''));
    const form=document.getElementById('note-form'),field=form.querySelector('textarea');
    const hint=form.querySelector('[data-note-feedback]'),submit=form.querySelector('button[type=submit]');
    const reset=form.querySelector('[data-note-reset]'),status=form.querySelector('#note-state');
    const controls=form.querySelector('.dialog-actions');
    const valid=()=>form.isConnected && form.closest('dialog')?.open && current(lesson);
    for(const button of form.parentElement.querySelectorAll('[data-note-draft]')){
      button.onclick=()=>{
        if(!valid()||submit.disabled)return;
        edit(lesson,Number(button.dataset.noteDraft));
        document.getElementById('line-note').focus();
      };
    }
    function showStatus(changed){
      reset.hidden=!changed;
      const atRisk=unprotected.has(key);
      status.hidden=!changed||(controls.hidden&&!atRisk);
      if(status.hidden)return;
      const message=atRisk?'未能暂存，请先保存或复制文字再离开。':
        field.value.trim()?'已暂存在此标签页，关闭前请保存。':'待清空这句笔记，保存后生效。';
      if(status.textContent!==message)status.textContent=message;
    }
    function update(){
      const changed=field.value!==prior&&Boolean(prior||field.value.trim());
      remember(key,changed?{prior,value:field.value}:null);
      showStatus(changed);
    }
    field.value=copy?.value??prior;
    showStatus(Boolean(copy));
    field.oninput=()=>{if(valid())update();};
    reset.onclick=()=>{
      if(!valid()||submit.disabled)return;
      prior=read(lesson)[id]??'';
      field.value=prior;
      update();
      hint.hidden=true;
      field.focus();
    };
    function warn(message){
      controls.hidden=false;
      hint.replaceChildren();
      const text=document.createElement('p');
      text.setAttribute('role','alert');
      text.textContent=message;
      hint.append(text);
      hint.hidden=false;
    }
    function conflict(remote){
      warn('另一页已更新这句笔记，你的文字还在编辑框里。');
      // 冲突期间只给出解决冲突的动作，避免普通“保存”反复弹出同一提示。
      controls.hidden=true;
      if(!unprotected.has(key))status.hidden=true;
      const latest=document.createElement('blockquote');
      latest.textContent=remote||'另一页已清空这句笔记。';
      hint.append(latest);
      function offer(label,run){
        const button=document.createElement('button');
        button.type='button';
        button.className='quiet';
        button.textContent=label;
        button.onclick=()=>{if(valid()&&!submit.disabled)run();};
        hint.append(button);
      }
      const adopt=value=>{
        controls.hidden=false;
        prior=remote;
        field.value=value;
        update();
        hint.hidden=true;
        field.focus();
      };
      offer('采用另一页',()=>adopt(remote));
      if(remote)offer('合并两份',()=>{
        const merged=remote+'\n'+field.value;
        if(merged.length>field.maxLength){
          hint.querySelector('[role=alert]').textContent='合并后超过 4000 字，请先精简编辑框里的内容。';
          return;
        }
        adopt(merged);
      });
      // 必须明确选择替换。排队期间若又有更新，提交时仍会再次比对。
      offer('用本页替换',()=>{adopt(field.value);form.requestSubmit();});
    }
    if(copy&&(notes[id]??'')!==prior)conflict(notes[id]??'');
    form.onsubmit=async event=>{
      event.preventDefault();
      if(submit.disabled||!valid())return;
      const text=field.value.trim();
      submit.disabled=true;
      field.readOnly=true;
      const commit=()=>{
        if(!valid())return;
        if(!flush())return warn('未能保存，请检查浏览器存储空间后重试。');
        const dest=read(lesson),latest=dest[id]??'';
        if(prior!==latest && text!==latest)return conflict(latest);
        if(text)dest[id]=text;else delete dest[id];
        if(!flush()){
          if(latest)dest[id]=latest;else delete dest[id];
          warn('写入失败，编辑框里的笔记已保留，请稍后重试。');
          return;
        }
        remember(key,null);
        closeModal();
        toast(text?'已保存这句的笔记':'已清除这句的笔记');
      };
      try { await (navigator.locks?navigator.locks.request(storageKey,commit):commit()); }
      catch { if(valid())warn('笔记暂时无法写入，请重试。'); }
      finally {submit.disabled=false;field.readOnly=false;}
    };
  }
  edit.hasUnprotectedDrafts=()=>unprotected.size>0;
  return edit;
}
