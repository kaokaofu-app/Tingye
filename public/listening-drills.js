import {formatTime} from './player.js';
import {escapeHtml as escape} from './html.js';
import {alignDictation} from './dictation-alignment.mjs';

const modes = {blind:'盲听',choice:'选词',cloze:'填空',dictation:'整句听写'};
const wordPattern = /[\p{L}\p{N}]+(?:['’‘‐‑-][\p{L}\p{N}]+)*/gu;
const words = text => [...String(text).matchAll(wordPattern)];
const normalize = (word,fold) => {
  const normalized = word.normalize('NFKC').replace(/[’‘]/g,"'").replace(/[‐‑]/g,'-');
  return fold ? normalized.toLowerCase() : normalized;
};
function read(key,fallback){try{return JSON.parse(localStorage.getItem(key)) ?? fallback;}catch{return fallback;}}
function save(key,value){try{localStorage.setItem(key,JSON.stringify(value));return true;}catch{/* 隐私模式下本轮仍可继续练习。 */return false;}}
const button = (action,title,attrs='') => `<button type="button" data-do="${action}" ${attrs}>${escape(title)}</button>`;

// 记录候选的原始位置：一句中两个相同的词可以分别选入、撤回，刷新后仍能对上原草稿。
function shuffle(array,seed){
  let x=2166136261;
  for(const c of seed)x=Math.imul(x^c.charCodeAt(0),16777619);
  const result=array.slice();
  for(let i=result.length-1;i>0;i--){
    x=(Math.imul(x,1664525)+1013904223)>>>0;
    const j=x%(i+1);[result[i],result[j]]=[result[j],result[i]];
  }
  return result;
}

// 全句按单词对齐，漏写一个词不会导致其后所有词都被误标。连接号与撇号属于单词本身。
export function compareDrillWords(reference,typed,fold=true){
  const a=words(reference).map(m=>m[0]),b=words(typed).map(m=>m[0]);
  // 编辑次数相同时，优先保留确实写对的词，再分别指出漏词和多词。
  const changes=alignDictation(a,b,{normalize:word=>normalize(word,fold),preferMatches:true,replacement:'wrong'});
  return changes && {total:a.length,changes,correct:!changes.length};
}

// 旧记录可能来自不同难度，或句子在校对后已经变短。只恢复当前题真实存在的空位。
// 选词按原词下标去重，即使同一句出现两个 “the”，也能分别放回词库。
export function restoreDrillValues(values,mode,blanks) {
  if(!Array.isArray(values))return [];
  if(mode==='cloze')return values.slice(0,blanks.length).map(v=>typeof v==='string'?v.slice(0,100):'');
  if(mode!=='choice')return [];
  const pool=new Set(blanks);
  return values.slice(0,blanks.length).map(i=>Number.isInteger(i)&&pool.delete(i)?i:null);
}

export function installListeningDrills({player,host,getLines}){
  const dialog=host.tagName==='DIALOG'?host:host.appendChild(document.createElement('dialog'));
  dialog.classList.add('ld-dialog');dialog.setAttribute('aria-label','精听练习');
  let mode='',stage='',lesson=null,scope=[],lines=[],at=0,chosen=new Set(),lastCheck=-1;
  let matches=[],blanks=[],pool=[],draft={},activeSlot=0,revealed=false,hints=0,feedback='',returnFocus;
  let oldLoop=false,oldRange=null,oldRepeat=1,oldGap=0,oldRate=1,repeat=1,gap=0;
  // 写满或被浏览器拒绝时，在当前网页内保留至多 128 条待存记录。
  // 额外的临时区只留当前句的输入、核对和设置，切句前提醒复制，绝不挤掉旧草稿。
  const scores=new Map(),unsaved=new Map(),overflow=new Map();
  const original=new Map();
  const stored=read('tingye.drills.prefs',{}),prefs={level:'normal',percent:60,fold:true,next:false,allHidden:false};
  if(['normal','hard','custom'].includes(stored.level))prefs.level=stored.level;
  for(const key of ['fold','next','allHidden'])if(typeof stored[key]==='boolean')prefs[key]=stored[key];
  if([0,1,3,5].includes(stored.repeat))prefs.repeat=stored.repeat;
  if([0,1,3].includes(stored.gap))prefs.gap=stored.gap;
  if(Number.isFinite(stored.percent))prefs.percent=Math.min(100,Math.max(10,Math.round(stored.percent)));
  let audioError='',invalid=new Set();
  const row=()=>lesson.sentences[lines[at]];
  const stamp=i=>formatTime(lesson.sentences[i].start);
  const historical=()=>`tingye.dictation.${lesson.id}.${row().id}`;
  const draftKey=()=>`tingye.drills.${mode}.${lesson.id}.${row().id}${mode==='cloze'?'.'+prefs.level+(prefs.level==='custom'?prefs.percent:''):mode==='choice'&&prefs.allHidden?'.all':''}`;
  // 同一份录音的不同分篇共用课程 ID，且都可能从第 0 行开始。按原句 ID 和原文核对。
  const belongs=item=>item.global||(lesson?.id===item.lessonId&&original.get(item.lineId)===item.source);
  function pending(key){
    const item=unsaved.get(key);
    return item&&belongs(item)&&item.lineId===row().id?item.value:undefined;
  }
  function snapshot(key){
    try{
      const value=localStorage.getItem(key);
      return value?.length>24000?undefined:value;
    }catch{return undefined;}
  }
  function flush(map,key,item){
    // 临时草稿存活时间可能很长。重试前保护其他窗口或导入操作刚写入的版本。
    const current=snapshot(key),same=current===JSON.stringify(item.value);
    item.conflict=!same&&current!==undefined&&current!==item.before;
    if(same||(!item.conflict&&current!==undefined&&save(key,item.value)))map.delete(key);
  }
  function updateNotices(){
    const media=dialog.querySelector('.ld-audio-error'),store=dialog.querySelector('.ld-unsaved');
    if(media){media.hidden=!audioError;media.textContent=audioError;}
    if(store){
      const active=[...unsaved.values()].filter(belongs);
      store.hidden=!overflow.size&&!active.length;
      if(store.hidden)return;
      const label=store.querySelector('[data-pending]');
      const message=overflow.size?'临时草稿已满。切句或退出前请复制当前输入。':
        active.some(item=>item.conflict)?'浏览器里已有更新的记录。请复制当前输入，避免丢失。':
        '有练习仅暂存在当前页。请在关闭或刷新网页前重试保存。';
      if(label.textContent!==message)label.textContent=message;
    }
  }
  function remember(key,value) {
    const map=unsaved.has(key)||(!overflow.has(key)&&unsaved.size<128)?unsaved:overflow;
    const item=map.get(key);
    if(item&&belongs(item)){
      item.value=value;
      flush(map,key,item);
    }else if(item||!save(key,value)){
      const global=key==='tingye.drills.prefs',line=global?null:row();
      // 读权限一并被拒时，权限恢复后只可向空键补写。
      const record={value,global,lessonId:lesson.id,lineId:line?.id,source:line?.en,before:snapshot(key)??null};
      // 相同键但原文已更换时，两份输入不能混用。
      if(item)overflow.set(key,{...record,conflict:true});
      else map.set(key,record);
    }
    updateNotices();
  }
  function retrySave(){
    for(const map of [unsaved,overflow])for(const [key,item] of map){
      if(belongs(item)&&!(map===overflow&&unsaved.has(key)))flush(map,key,item);
    }
    updateNotices();
    if(dialog.querySelector('.ld-unsaved')?.hidden)dialog.querySelector('[data-do=close]')?.focus({preventScroll:true});
  }
  function playbackError(e) {
    if(!mode)return;
    audioError=e.detail?.msg||'本句录音未能播放。请检查网络后重听本句。';
    refreshAudio();updateNotices();
  }
  function playbackReady() {
    if(mode&&audioError){audioError='';updateNotices();}
  }
  function pause(){player.cancelGap();player.audio.pause();}
  function close(restoreFocus=true){
    if(!mode)return;
    if(player.lesson===lesson&&!player.training){
      pause();player.segment=null;
      player.configureRepeat(oldRepeat,oldGap);player.setLoop(oldLoop);
      player.audio.playbackRate=oldRate;
      if(oldRange)player.setRange(oldRange);
    }
    mode='';lesson=null;scores.clear();original.clear();overflow.clear();audioError='';
    if(dialog.open)dialog.close();host.hidden=true;dialog.replaceChildren();
    if(restoreFocus&&returnFocus?.isConnected)returnFocus.focus({preventScroll:true});
  }
  function loadLine(){
    overflow.clear();
    const line=row();matches=words(line.en);
    const rate=prefs.level==='hard'?.75:prefs.level==='custom'?prefs.percent/100:.4;
    const known=prefs.allHidden?0:Math.min(3,Math.floor(matches.length/3));
    const count=mode==='cloze'?Math.ceil(matches.length*rate):matches.length-known;
    const indices=matches.map((_,i)=>i);
    blanks=shuffle(indices,`${lesson.id}/${line.id}/${mode}`).slice(0,count).sort((a,b)=>a-b);
    pool=shuffle(blanks,`${line.id}/choices`);
    if(pool.length>1&&pool.every((x,i)=>x===blanks[i]))pool.push(pool.shift());
    const priorDraft=pending(draftKey())??read(draftKey(),{});
    draft={values:restoreDrillValues(priorDraft.values,mode,blanks),text:priorDraft.text};
    if(typeof draft.text!=='string'){
      const prior=mode==='dictation'?(pending(historical())??read(historical(),{})):{};
      draft.text=typeof prior?.text==='string'?prior.text:'';
    }
    draft.text=draft.text.slice(0,6000);
    activeSlot=Math.max(0,blanks.findIndex((_,i)=>!Number.isInteger(draft.values[i])));
    revealed=false;hints=0;feedback='';invalid.clear();
  }
  function move(pos,play=false){
    if(pos<0||pos>=lines.length)return;
    at=pos;loadLine();player.goLine(lines[at],play);
    render(mode==='dictation'&&matchMedia('(pointer:fine)').matches?'[data-text]':'[data-do=toggle]');
    dialog.scrollTop=0;
  }
  function configureAudio(){
    // 训练和主界面共用 AudioDesk 的句尾计时器、等待间隔和原声；只保存/恢复进入时的循环设置。
    player.configureRepeat(repeat,gap);player.setLoop(repeat!==1);
  }
  function audioLabel(){return player.gapTimer?'取消等待':player.audio.paused?'播放':'暂停';}
  function refreshAudio(){
    const control=mode&&dialog.querySelector('[data-do=toggle]');
    if(control)control.textContent=audioLabel();
  }
  function open(kind,index,single=false){
    if(!Object.hasOwn(modes,kind)){close();return;}
    if(!player.lesson?.sentences?.length)return;
    if(mode)close(false);
    player.training?.close();
    lesson=player.lesson;returnFocus=document.activeElement;
    const supplied=getLines?getLines():lesson.sentences.map((_,i)=>i);
    scope=[...new Set(supplied||[])].filter(i=>Number.isInteger(i)&&lesson.sentences[i]&&words(lesson.sentences[i].en).length).sort((a,b)=>a-b);
    if(!scope.length){lesson=null;document.dispatchEvent(new CustomEvent('tingye:listen-mode-exit'));return false;}
    for(const i of scope)original.set(lesson.sentences[i].id,lesson.sentences[i].en);
    oldLoop=player.loop;oldRange=player.range?{...player.range}:null;oldRepeat=player.repeatLimit;oldGap=player.repeatGap;
    oldRate=player.audio.playbackRate;
    repeat=prefs.repeat===0?Infinity:[1,3,5].includes(prefs.repeat)?prefs.repeat:oldLoop?oldRepeat:1;
    gap=[0,1,3].includes(prefs.gap)?prefs.gap:oldGap;
    pause();configureAudio();
    mode=kind;scores.clear();lines=scope.slice();at=Math.max(0,scope.indexOf(Number.isInteger(index)?index:player.index));
    if(mode==='dictation'&&single){lines=[scope[at]];at=0;}
    stage=mode==='dictation'&&!single?'choose':'work';
    chosen=new Set(scope.slice(at,at+10));lastCheck=-1;
    if(stage==='work'){loadLine();player.goLine(lines[at],false);}
    host.hidden=false;render();
    if(!dialog.open)dialog.showModal();
    dialog.scrollTop=0;
    dialog.querySelector('h2')?.focus({preventScroll:true});
  }
  function chooseList(){
    return `<p>选择本次要听写的句子</p><div class="ld-picker-tools">${button('all',chosen.size===scope.length?'取消全选':'全选')}<span data-count>已选 ${chosen.size} 句</span></div>
      <div class="ld-pick-list">${scope.map((index,i)=>`<label><input type="checkbox" data-pick="${i}" ${chosen.has(index)?'checked':''}><span><small>第 ${index+1} 句 · <time>${stamp(index)}</time></small><span lang="en">${escape(lesson.sentences[index].en)}</span></span></label>`).join('')}</div>
      <button type="button" class="ld-primary" data-do="start" ${chosen.size?'':'disabled'}>开始听写</button>`;
  }
  function totals(){
    let total=0,wrong=0,missing=0,extra=0;
    for(const score of scores.values()){
      total+=score.total;
      for(const c of score.changes){if(c.kind==='wrong')wrong++;else if(c.kind==='missing')missing++;else extra++;}
    }
    const rate=total?Math.round(100*Math.max(0,total-wrong-missing-extra)/total)+'%':'—';
    return `错词 ${wrong} · 漏词 ${missing} · 多写 ${extra} · 正确率 ${rate}`;
  }
  function sentence(){
    let out='',end=0;
    matches.forEach((m,i)=>{
      out+=escape(row().en.slice(end,m.index));end=m.index+m[0].length;
      const slot=blanks.indexOf(i);
      if(mode==='blind'&&!revealed&&slot>=hints){out+='<span class="ld-gap" aria-label="未揭示单词">____</span>';return;}
      if(slot<0||revealed||mode==='blind'){out+=escape(m[0]);return;}
      if(mode==='choice'){
        const source=draft.values[slot],filled=Number.isInteger(source)&&pool.includes(source);
        out+=button('slot',filled?matches[source][0]:String(slot+1),`class="ld-slot" data-i="${slot}" aria-label="第 ${slot+1} 空${filled?'，'+escape(matches[source][0])+'，点击放回':'，点击选择空位'}" aria-pressed="${slot===activeSlot}"${invalid.has(slot)?' data-invalid':''}`);
      }else{
        out+=`<input type="text" lang="en" data-blank="${slot}" aria-label="第 ${slot+1} 空" placeholder="${slot+1}"${invalid.has(slot)?' aria-invalid="true"':''} maxlength="100" autocomplete="off" autocapitalize="off" spellcheck="false" value="${escape(draft.values[slot]||'')}">`;
      }
    });
    return out+escape(row().en.slice(end));
  }
  function options(){
    if(mode==='choice'||mode==='blind')return `<label class="ld-mask-choice"><input type="checkbox" data-setting="allHidden" ${prefs.allHidden?'checked':''}>隐藏全部提示词</label>`;
    if(mode!=='cloze')return '';
    return `<details class="ld-settings"><summary>填空设置</summary><label>难度 <select data-setting="level">${[['normal','普通'],['hard','困难'],['custom','自定']].map(([v,l])=>`<option value="${v}" ${prefs.level===v?'selected':''}>${l}</option>`).join('')}</select></label>
      ${prefs.level==='custom'?`<label>挖空比例 <input type="number" data-setting="percent" min="10" max="100" step="1" value="${prefs.percent}"> %</label>`:''}
      <label><input type="checkbox" data-setting="fold" ${prefs.fold?'checked':''}>忽略大小写</label><label><input type="checkbox" data-setting="next" ${prefs.next?'checked':''}>答对后进入下一句</label></details>`;
  }
  function render(focus){
    const expanded=[...dialog.querySelectorAll('details[open]')].map(el=>el.className);
    const closeButton=button('close','退出','aria-label="退出精听练习"');
    let body;
    if(stage==='choose')body=chooseList();
    else if(stage==='done'){
      const missing=lines.length-scores.size;
      body=`<h3>${missing?'还有 '+missing+' 句未核对':'本次听写已完成'}</h3>
        <p>已核对 ${scores.size} / ${lines.length} 句</p>${scores.size?'<p>'+totals()+'</p>':''}
        ${button('resume',missing?'继续未核对的句子':'返回练习','class="ld-primary"')}`;
    }
    else{
      const pos=lines[at];
      const selectPlayback=(name,values,current,label)=>`<label>${label} <select data-playback="${name}">${values.map(([v,t])=>`<option value="${v}" ${v===current?'selected':''}>${t}</option>`).join('')}</select></label>`;
      const audio=`<div class="ld-actions ld-player">${button('toggle',audioLabel(),'class="ld-primary"')}${button('play','重听本句')}${mode==='dictation'?button('back','回退 2 秒'):''}</div>
        <details class="ld-settings ld-audio"><summary>播放设置</summary>
        ${selectPlayback('rate',[.5,.6,.75,.9,1,1.25,1.5,1.75,2].map(n=>[n,n+'×']),player.audio.playbackRate,'语速')}
        ${selectPlayback('repeat',[[1,'1 次'],[3,'3 次'],[5,'5 次'],[0,'不限次数']],Number.isFinite(repeat)?repeat:0,'本句播放次数')}
        ${selectPlayback('gap',[[0,'无间隔'],[1,'1 秒'],[3,'3 秒']],gap,'重复间隔')}</details>`;
      const choices=mode==='choice'&&!revealed?`<div class="ld-choices" role="group" aria-label="候选词">${pool.map(i=>button('word',matches[i][0],`data-i="${i}" ${draft.values.includes(i)?'disabled':''}`)).join('')}</div>`:'';
      const input=mode==='dictation'?`<label class="ld-writing">写下听到的这一句<textarea rows="3" lang="en" data-text maxlength="6000" autocapitalize="off" autocomplete="off" spellcheck="false">${escape(draft.text)}</textarea></label>`:`<p class="ld-sentence" lang="en">${sentence()}</p>`;
      const progress=`第 ${at+1} / ${lines.length} 句${scope.length===lesson.sentences.length&&lines.length===scope.length?'':' · 原文第 '+(pos+1)+' 句'} · ${stamp(pos)}`;
      body=`<p class="ld-progress">${progress}</p>${audio}
        <p class="ld-audio-error" role="alert" hidden></p>
        ${mode==='dictation'?`<p class="ld-stats" ${scores.size?'':'hidden'}>${totals()}</p>`:''}${options()}${input}${choices}
        ${mode==='dictation'&&revealed?'<p class="ld-reference" lang="en">'+escape(row().en)+'</p>':''}
        <p class="ld-feedback" role="status">${feedback}</p><div class="ld-actions">
        ${mode==='blind'?button('hint','提示一个词',hints===blanks.length||revealed?'disabled':''):button('check','核对','class="ld-primary"'+(revealed&&mode!=='dictation'?' disabled':''))}
        ${button('reveal',revealed?'收起原句':'看原句')}</div>
        <footer>${button('prev','上一句',at===0?'disabled':'')}${button('next','下一句',at===lines.length-1?'disabled':'')}${mode==='dictation'?button('finish','完成听写'):''}</footer>`;
    }
    dialog.innerHTML=`<div class="ld-body"><header><h2 tabindex="-1">${modes[mode]}</h2>${closeButton}</header>
      <div class="ld-unsaved" role="alert" hidden><span data-pending></span>${button('save','重试保存')}</div>${body}</div>`;
    for(const panel of dialog.querySelectorAll('details'))if(expanded.includes(panel.className))panel.open=true;
    updateNotices();
    if(focus){
      const target=dialog.querySelector(focus);
      if(target&&!target.disabled)target.focus({preventScroll:true});
      else dialog.querySelector('[data-do=reveal]')?.focus({preventScroll:true});
    }
  }
  function check(){
    if(mode==='dictation'){
      if(!draft.text.trim()){feedback='先写下听到的内容。';render('[data-text]');return;}
      const score=compareDrillWords(row().en,draft.text);
      if(!score){feedback='这次输入太长，请只填写当前句。';render('[data-text]');return;}
      scores.set(row().id,score);remember(historical(),{text:draft.text,correct:score.correct});
      revealed=true;
      feedback=score.correct?'整句写对了。':score.changes.map(c=>c.kind==='missing'?'漏写 '+escape(c.expected):c.kind==='extra'?'多写 '+escape(c.typed):'错词 '+escape(c.typed)+' → '+escape(c.expected)).join('；');
    }else{
      invalid.clear();
      const errors=blanks.flatMap((i,slot)=>{
        const v=draft.values[slot];
        const actual=mode==='choice'?(Number.isInteger(v)?matches[v]?.[0]:''):v;
        const ok=typeof actual==='string'&&normalize(actual.trim(),mode==='choice'||prefs.fold)===normalize(matches[i][0],mode==='choice'||prefs.fold);
        if(!ok)invalid.add(slot);
        return ok?[]:[slot+1];
      });
      feedback=errors.length?'再听听第 '+errors.join('、')+' 空。':'全部填对了。';
      if(!errors.length&&mode==='cloze'&&prefs.next&&at<lines.length-1){move(at+1,true);return;}
    }
    render('[data-do="check"]');
    dialog.querySelector('.ld-feedback').scrollIntoView({block:'nearest'});
  }
  function click(e){
    const checkbox=e.target.closest('[data-pick]');
    if(checkbox){
      const i=Number(checkbox.dataset.pick),start=e.shiftKey&&lastCheck>=0?lastCheck:i;
      for(let j=Math.min(start,i);j<=Math.max(start,i);j++){
        if(checkbox.checked)chosen.add(scope[j]);else chosen.delete(scope[j]);
        dialog.querySelector(`[data-pick="${j}"]`).checked=checkbox.checked;
      }
      lastCheck=i;dialog.querySelector('[data-count]').textContent='已选 '+chosen.size+' 句';dialog.querySelector('[data-do=start]').disabled=!chosen.size;
      dialog.querySelector('[data-do=all]').textContent=chosen.size===scope.length?'取消全选':'全选';return;
    }
    const b=e.target.closest('[data-do]');
    if(!b||b.disabled)return;
    const action=b.dataset.do;
    if(action==='save'){retrySave();return;}
    if(action==='close'){exitToReading();return;}
    if(action==='all'){chosen=chosen.size===scope.length?new Set():new Set(scope);lastCheck=-1;render('[data-do=all]');return;}
    if(action==='start'){lines=scope.filter(i=>chosen.has(i));if(lines.length){stage='work';move(0,true);}return;}
    if(action==='resume'){
      stage='work';
      const todo=lines.findIndex(i=>!scores.has(lesson.sentences[i].id));
      move(todo<0?at:todo,false);return;
    }
    if(action==='finish'){pause();stage='done';render('[data-do=resume]');dialog.scrollTop=0;return;}
    if(action==='prev'||action==='next'){move(at+(action==='next'?1:-1),true);return;}
    if(action==='play'){player.goLine(lines[at],true);refreshAudio();return;}
    if(action==='toggle'){
      if(player.gapTimer||!player.audio.paused)pause();
      else if(player.segment===lines[at]&&player.position>=row().start&&player.position<row().end-.04)player.start();
      else player.goLine(lines[at],true);
      refreshAudio();return;
    }
    if(action==='back'){
      const rewind=Math.max(row().start,Math.min(row().end,player.position)-2);
      player.goLine(lines[at],false);player.seek(rewind);player.start();return;
    }
    if(action==='check'){check();return;}
    if(action==='reveal')revealed=!revealed;
    if(action==='hint')hints=Math.min(blanks.length,hints+1);
    if(action==='slot'){activeSlot=Number(b.dataset.i);draft.values[activeSlot]=null;invalid.delete(activeSlot);feedback='';}
    if(action==='word'){
      const index=Number(b.dataset.i);
      if(!pool.includes(index)||draft.values.includes(index))return;
      invalid.delete(activeSlot);draft.values[activeSlot]=index;
      const empty=blanks.findIndex((_,i)=>!Number.isInteger(draft.values[i]));
      activeSlot=empty>=0?empty:0;feedback='';
    }
    const selecting=action==='word'||action==='slot';
    if(selecting)remember(draftKey(),draft);
    // 键盘选词后，焦点留在候选区。最后一个空填完可直接按回车核对。
    const keyboard=selecting&&e.detail===0;
    const next=pool.every(i=>draft.values.includes(i))?'[data-do=check]':'[data-do=word]:enabled';
    render(keyboard?next:selecting?`[data-do="slot"][data-i="${activeSlot}"]`:`[data-do="${action}"]`);
    if(keyboard)dialog.querySelector(next)?.scrollIntoView({block:'nearest'});
  }
  function input(e){
    if(stage!=='work')return;
    if(e.target.hasAttribute('data-text')){
      draft.text=e.target.value;
      // 修改了已经核对的答案时，旧得分立即作废，避免“完成”页仍显示满分。
      if(scores.delete(row().id)){
        const stats=dialog.querySelector('.ld-stats');
        stats.textContent=totals();stats.hidden=!scores.size;
      }
    }
    else if(e.target.hasAttribute('data-blank')){
      const index=Number(e.target.dataset.blank);
      draft.values[index]=e.target.value;
      invalid.delete(index);e.target.removeAttribute('aria-invalid');
    }
    else return;
    remember(draftKey(),draft);
    if(feedback){feedback='';dialog.querySelector('.ld-feedback').textContent='';}
  }
  function change(e){
    const playback=e.target.dataset.playback;
    if(playback){
      const value=Number(e.target.value);
      if(playback==='rate')player.audio.playbackRate=value;
      else{
        if(playback==='repeat'){repeat=value||Infinity;prefs.repeat=value;}
        if(playback==='gap'){gap=value;prefs.gap=value;}
        const index=lines[at], position=player.position;
        configureAudio();
        if(position>=row().start&&position<row().end){player.segment=index;player.tick();}
        remember('tingye.drills.prefs',prefs);refreshAudio();
      }
      return;
    }
    const setting=e.target.dataset.setting;if(!setting)return;
    if(setting==='level')prefs.level=e.target.value;
    else if(setting==='percent')prefs.percent=Math.max(10,Math.min(100,Math.round(Number(e.target.value))||60));
    else prefs[setting]=e.target.checked;
    remember('tingye.drills.prefs',prefs);loadLine();render();const settings=dialog.querySelector('.ld-settings:not(.ld-audio)');if(settings)settings.open=true;
    dialog.querySelector(`[data-setting="${setting}"]`)?.focus();
  }
  function keydown(e){
    // 模态练习的按键只作用于练习，不穿透到页面的原声播放快捷键。
    e.stopPropagation();
    if(e.isComposing||e.repeat)return;
    if(stage==='work'&&e.key===' '&&!e.target.closest('button,input,select,summary,textarea')){
      e.preventDefault();dialog.querySelector('[data-do=toggle]').click();return;
    }
    if(e.key==='Enter'&&!e.isComposing&&(e.target.hasAttribute('data-blank')||(e.ctrlKey||e.metaKey)&&e.target.hasAttribute('data-text'))){e.preventDefault();check();}
  }
  function exitToReading(){close();document.dispatchEvent(new CustomEvent('tingye:listen-mode-exit'));}
  function cancel(e){e.preventDefault();exitToReading();}
  const receive=e=>open(e.detail?.mode,e.detail?.index,e.detail?.single===true);
  dialog.addEventListener('click',click);dialog.addEventListener('input',input);dialog.addEventListener('change',change);
  dialog.addEventListener('keydown',keydown);dialog.addEventListener('cancel',cancel);
  document.addEventListener('tingye:listen-mode',receive);
  document.addEventListener('tingye:audio-error',playbackError);
  player.audio.addEventListener('playing',playbackReady);
  for(const event of ['play','pause','playing','ended'])player.audio.addEventListener(event,refreshAudio);
  host.hidden=true;
  return {open,close,get active(){return Boolean(mode);},destroy(){
    close();unsaved.clear();document.removeEventListener('tingye:listen-mode',receive);
    document.removeEventListener('tingye:audio-error',playbackError);
    player.audio.removeEventListener('playing',playbackReady);
    for(const event of ['play','pause','playing','ended'])player.audio.removeEventListener(event,refreshAudio);
    dialog.removeEventListener('click',click);dialog.removeEventListener('input',input);dialog.removeEventListener('change',change);
    dialog.removeEventListener('keydown',keydown);dialog.removeEventListener('cancel',cancel);
    if(dialog!==host)dialog.remove();
  }};
}
