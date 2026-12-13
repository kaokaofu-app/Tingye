import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {label} from './paper-attempt.js';
import {readingQuestion} from './reading-retry.js';
import {attachReadingWords} from './reading-words.mjs';
import {attachReference} from './paper-reference.mjs';
import {skillKey,skillParts,validSkill} from './skill-state.mjs';
import {writingCount,writingGuide,englishWords} from './writing-guide.mjs';

const blankRE = /〔(\d+)〕|【(\d+)】|_+\s*(\d+)\s*_+/g;
const fresh = round=>({round,updatedAt:Date.now(),submittedAt:0,answers:{},draft:'',right:0});
const correct = (item,answers)=>answers[item.n]===item.q.key;
const score = (items,answers)=>items.filter(item=>correct(item,answers)).length;
const button = (name,text,cls='')=>'<button type="button" class="'+cls+'" data-sa="'+name+'">'+text+'</button>';

// 复用错题重练已核对的段落、选项顺序和原文定位。每次只建立本篇的题号索引。
export function skillContent(paper,part) {
  if (!Object.hasOwn(skillParts,part) || !validSkill(paper?.id,part,fresh(0))) return null;
  const {from,to,name} = skillParts[part];
  if (!from) {
    const prompt = paper[part]?.prompt;
    return typeof prompt === 'string' && prompt.trim() ?
      {name,part,items:[],prompt,guide:part==='writing'?writingGuide(prompt):null} : null;
  }
  const items = Array.from({length:to-from+1},(_,i)=>readingQuestion(paper,from+i));
  const block = paper.reading?.blocks?.find(b=>b.questions?.[0]?.n===from);
  if (!block || items.some((item,i)=>!item || item.q!==block.questions[i]) || block.questions.length!==items.length) return null;
  const first=items[0];
  if (part==='cloze' && (new Set(items.map(item=>item.q.key)).size !== items.length ||
    items.some(item=>first.letters.some(k=>item.q.options[k]!==first.q.options[k])))) return null;
  const article = first.type==='passage' ? first.source.excerpts.map(row=>row.text) : first.sections;
  return {part,name,items,article,block};
}

export function acceptsSkillRecord(id,task,data) {
  if (!validSkill(id,task.part,data)) return false;
  const {items} = task;
  const known = items.every(q=>!data.answers[q.n] || q.letters.includes(data.answers[q.n]));
  // 迁移来的记录仍要比对当前卷的题目和可选段落，不能显示与本次原卷矛盾的得分。
  return known && (!data.submittedAt || data.right===score(items,data.answers));
}

// 只允许本篇的当前一轮写入。每份记录是一整个 JSON，提交不会先存一半答案再改成绩。
// 用 Web Locks 跨页串行，低版本浏览器也会在写入前检查上次读到的原值。
export function createSkillStore(id,task,{storage=()=>localStorage,locks=globalThis.navigator?.locks}={}) {
  const key = skillKey(id,task.part);
  let raw = null, problem = '', data = fresh(0), serial = Promise.resolve(), pending = null;
  function read() {
    try {
      raw = storage().getItem(key);
      if (raw!==null) {
        let prior;
        try { prior=JSON.parse(raw); } catch {}
        if (!acceptsSkillRecord(id,task,prior)) {
          problem='invalid';
          return;
        }
        data=prior;
      } else data=fresh(0);
      problem='';
    } catch { problem='storage'; }
  }
  read();
  const changed = ()=>{
    if (problem==='invalid' || problem==='stale') return;
    try { if (storage().getItem(key)!==raw) problem='stale'; }
    catch { problem='storage'; }
  };
  const commit = entry=>{
    if (!entry || entry!==pending) return false;
    changed();
    if (problem==='invalid'||problem==='stale') return false;
    try {
      const area = storage();
      if (area.getItem(key)!==raw) { problem='stale'; return false; }
      area.setItem(key,entry.text);
      raw=entry.text;
      data=entry.value;
      pending=null;
      problem='';
      return true;
    } catch { problem='storage'; return false; }
  };
  function save(value) {
    if (!acceptsSkillRecord(id,task,value)) return Promise.resolve(false);
    const entry = pending = {value,text:JSON.stringify(value)};
    serial = serial.then(async()=>{
      // 连续输入只保留最新的完整文稿，包括用户立刻点击提交或离开页面时的最后几个字。
      if (entry!==pending) return false;
      try {
        return locks ? await locks.request(key,()=>commit(entry)) : commit(entry);
      } catch {
        if (entry===pending) problem='storage';
        return false;
      }
    });
    return serial;
  }
  return {key,save,changed,read,get data(){return data;},get problem(){return problem;},
    get dirty(){return !!pending;},flush:()=>commit(pending),discard:()=>{pending=null;read();}};
}

function textPart(text) {return '<span class="original-text">'+esc(text)+'</span>';}
function readingHTML(task) {
  const {article,part,items}=task;
  const paragraphs=article.map((line,i)=>{
    if (part==='cloze') {
      let html='',last=0;
      for(const hit of line.matchAll(blankRE)) {
        const n=Number(hit[1]||hit[2]||hit[3]);
        if (n<26 || n>35) continue;
        html+=textPart(line.slice(last,hit.index))+'<button type="button" class="sa-gap" data-gap="'+n+'">'+n+'</button>';
        last=hit.index+hit[0].length;
      }
      return '<p>'+html+textPart(line.slice(last))+'</p>';
    }
    if (part==='match') {
      const k=items[0].letters[i];
      return '<p class="sa-segment" data-ref="'+i+'"><b>'+k+'</b>'+textPart(line.replace(/^[A-Z][)）.．]?\s*/,''))+'</p>';
    }
    return '<p data-ref="'+i+'">'+textPart(line)+'</p>';
  }).join('');
  // 点词模块只处理原文区的文本节点。选词空位保持按钮，开关查义不会改动已答内容。
  return '<div class="reading-blocks"><details open><summary hidden>阅读原文</summary>'+
    '<div class="sa-prose" lang="en">'+paragraphs+'</div></details></div>';
}

function referenceHTML(item,chosen) {
  const {source,q,n,type}=item;
  const value = q.key + (type==='match' ? ' 段' : type==='blank' ? ' · '+q.options[q.key] : '');
  const feedback = chosen===q.key ? '答对了' : chosen?'你选了 '+chosen:'本题未答';
  const rows=source.indexes.map(i=>{
    const {label,text}=source.excerpts[i];
    let line=esc(text);
    if (type==='blank') line=line.replace(blankRE,(raw,a,b,c)=>+((a||b||c))===n?'<strong>'+esc(q.options[q.key])+'</strong>':raw);
    return '<div class="sa-ref"><button type="button" data-sa-ref="'+i+'">'+icon('locate',16)+esc(label)+'</button>'+
      (type==='match'?'':'<p lang="en">'+line+'</p>')+'</div>';
  }).join('');
  return '<section class="sa-feedback"><h3>'+esc(feedback)+' · 正确答案 '+esc(value)+'</h3>'+
    (type==='passage'?'<p>按关键词定位的参考段落，请结合全文核对。</p>':'')+rows+'</section>';
}

function decision(root, signal, heading, detail, confirmText, allowReturn) {
  const dialog=document.createElement('dialog');
  dialog.className='sa-confirm';dialog.setAttribute('aria-labelledby','sa-check');
  dialog.innerHTML='<h2 id="sa-check">'+esc(heading)+'</h2><p>'+esc(detail)+'</p><div>'+
    button('cancel','取消')+(allowReturn?button('goto','回到未答题'):'')+button('confirm',esc(confirmText),'primary')+'</div>';
  root.append(dialog);
  return new Promise(resolve=>{
    const stop=()=>dialog.close();
    dialog.addEventListener('close',()=>{
      signal.removeEventListener('abort',stop);
      dialog.remove();
      resolve(dialog.returnValue);
    },{once:true});
    signal.addEventListener('abort',stop,{once:true});
    dialog.onclick=e=>{
      const choice=e.target.closest('button')?.dataset.sa;
      if (choice) dialog.close(choice);
    };
    dialog.showModal();
  });
}

function frame(task, title, graded) {
  const reading=!!task.items.length;
  const left=reading?'阅读原文':'题目', right=graded?(reading?'核对答案':'修订稿'):'作答';
  return '<section class="skill-attempt" data-part="'+task.part+'" data-pane="'+(reading?'source':'response')+'">'+
    '<div class="sa-header"><button type="button" class="sa-back" aria-label="返回读写专项" data-sa="back">'+icon('left',19)+'</button>'+
    '<div class="sa-title"><h1 tabindex="-1">'+task.name+'</h1><p>'+esc(title)+'</p></div>'+
    '<div class="sa-summary"><span data-sa-progress role="status"></span><small data-sa-save></small></div>'+
    button(graded?'redo':'submit',graded?'重新练习':'提交练习',graded?'outline':'primary')+'</div>'+
    '<div class="sa-alert" role="alert" hidden></div>'+
    '<div class="sa-tabs" role="group" aria-label="练习内容">'+button('source',left)+button('response',right)+'</div>'+
    '<div class="sa-work"><section class="sa-source sa-panel" aria-label="'+left+'">'+
    '<div class="sa-panel-title"><h2>'+left+'</h2></div><div class="sa-scroll" tabindex="0" role="region" aria-label="原题材料" data-sa-material></div></section>'+
    '<section class="sa-response sa-panel" aria-label="'+right+'">'+
    (reading?'<div class="sa-index" role="group" aria-label="题号"></div>'+
      '<div class="sa-scroll" tabindex="0" role="region" aria-label="题目与选项" data-sa-question></div>'+
      '<div class="sa-move">'+button('prev',icon('left',16)+'上一题')+'<span></span>'+button('next','下一题'+icon('right',16))+'</div>':
      '<div class="sa-scroll sa-composition" tabindex="0" role="region" aria-label="英文作答"></div>')+
    '</section></div></section>';
}

function choicesHTML(item,answers,graded) {
  const {n,letters,type,q}=item;
  const chosen=answers[n]||'';
  const heading = type==='blank'?'第 '+n+' 空':'第 '+n+' 题';
  const rule=type==='blank'?'每个词只能使用一次。':type==='match'?'选择对应段落。同一段可选多次。':'请选择一个答案。';
  const brief = type==='blank' ? '<p lang="en" class="sa-context">'+esc(item.source.excerpts[0].text).replace(blankRE,(raw,a,b,c)=>
    Number(a||b||c)===n?'<strong>'+n+'</strong>':raw)+'</p>' : '<p lang="en" class="sa-stem">'+esc(item.stem)+'</p>';
  const choices=letters.map(k=>{
    const used = type==='blank' && chosen!==k ? Object.keys(answers).find(id=>answers[id]===k) : null;
    const value = type==='match'?'':'<span lang="en">'+esc(q.options[k])+'</span>';
    const state = !graded?'':k===q.key?'correct':k===chosen?'wrong':'';
    return '<button type="button" data-choice="'+k+'" data-choice-state="'+state+'" aria-pressed="'+(chosen===k)+'"'+
      (used||graded?' disabled':'')+'><b>'+k+'</b>'+value+
      (used&&!graded?'<small>第 '+used+' 空已用</small>':state?icon(state==='correct'?'check':'close',16):'')+'</button>';
  }).join('');
  return '<div class="sa-row"><h2 tabindex="-1">'+heading+'</h2>'+
    (!graded && chosen?button('remove','清除选择'):'')+'</div>'+brief+
    (graded?'<p class="sa-guide">我的选择　'+(chosen||'未答')+'</p>':'<p class="sa-guide">'+rule+'</p>')+
    '<div class="sa-options sa-'+type+'" role="group" aria-label="'+heading+'选项">'+choices+'</div>'+
    (graded?referenceHTML(item,chosen):'');
}

function download(task,data,id) {
  const text=task.items.length?task.items.map(({n})=>n+'. '+(data.answers[n]||'—')).join('\n'):
    data.draft+(Object.hasOwn(data,'revision')?'\n\n修订稿\n'+data.revision:'');
  const link=document.createElement('a');
  link.download=id+'-'+task.part+'.txt';
  link.href=URL.createObjectURL(new Blob(['\uFEFF',text],{type:'text/plain;charset=utf-8'}));
  link.click();
  setTimeout(()=>URL.revokeObjectURL(link.href),30000);
}

export function mountSkillAttempt({root,signal,paper,part,back,wordLookup,toast}) {
  if (signal.aborted) return;
  const task=skillContent(paper,part);
  if (!task) {
    root.innerHTML='<section class="skill-attempt sa-unavailable"><h2>暂时无法核对这道原题</h2><p>题面或选项不完整，已暂停作答。已保存的记录不受影响。</p>'+
      button('back','返回读写专项','outline')+'</section>';
    root.querySelector('[data-sa="back"]').onclick=back;
    return;
  }
  const {items,guide}=task, reading=!!items.length, name=label(paper);
  const store=createSkillStore(paper.id,task);
  let state=store.data, view, work, index=0, confirming=false, transient=false;
  const graded=()=>!!state.submittedAt;
  const $=selector=>work.querySelector(selector);
  const action=name=>$('[data-sa="'+name+'"]');
  const alive=()=>!signal.aborted && work.isConnected;
  const current=()=>items[index];
  const visibleTab=()=>$('.sa-tabs').offsetWidth!==0;
  const progress=()=>Object.keys(state.answers).length;
  const available=()=>reading?progress()>0:englishWords(state.draft)>0;

  function refresh() {
    if (!alive()) return;
    const warning=$('.sa-alert'),problem=store.problem;
    if (warning.dataset.reason!==(problem||'')) {
      warning.dataset.reason=problem;
      warning.hidden=!problem;
      const detail={invalid:'本机记录与原卷不符，已保护原记录。',stale:'另一页刚更新了这项练习，本页不会覆盖它。',storage:'浏览器暂时无法保存，请检查存储空间。'}[problem];
      warning.innerHTML=problem?'<span>'+detail+' 目前仅保留在本页。</span><div>'+button('download','下载作答')+
        (problem==='storage'?button('save','重试保存'):problem==='stale'?button('reload','读取新版'):'')+'</div>':'';
    }
    const marked=graded();
    const count=reading?(marked?'答对 '+state.right+' / '+items.length:'已答 '+progress()+' / '+items.length):
      marked?'已交卷':englishWords(state.draft)+' 词';
    const info=$('[data-sa-progress]');
    if (info.textContent!==count) info.textContent=count;
    $('[data-sa-save]').textContent=store.problem||transient?'临时作答':store.dirty?'正在保存':
      state.submittedAt||available()||state.round||state.draft?'已存本机':'独立练习';
    if (!marked) action('submit').disabled=confirming || !available();
    else action('redo').disabled=confirming;
  }
  function stage(change) {
    state={...state,...change,updatedAt:Date.now()};
    if (!transient && !['stale','invalid'].includes(store.problem)) {
      void store.save(state).then(refresh);
    }
    refresh();
  }
  function pane(which) {
    work.dataset.pane=which;
    for (const name of ['source','response']) action(name).setAttribute('aria-pressed',String(which===name));
  }
  function locate(element) {
    const scope=view.signal;
    requestAnimationFrame(()=>{
      if (scope.aborted || !element?.isConnected) return;
      const panel=$('[data-sa-material]');
      if (panel.clientHeight) {
        const offset=element.getBoundingClientRect().top-panel.getBoundingClientRect().top+panel.scrollTop;
        panel.scrollTop=Math.max(0,offset-Math.min(95,panel.clientHeight*.22));
      }
    });
  }
  function materialTarget(item,i) {
    if (part==='cloze') return $('[data-gap="'+item.n+'"]');
    return $('[data-ref="'+(part==='match'?item.letters.indexOf(item.q.key):i)+'"]');
  }
  function activeArticle(move=false) {
    const item=current();
    for (const gap of work.querySelectorAll('[data-gap]')) {
      const n=Number(gap.dataset.gap),picked=state.answers[n];
      gap.textContent=n+(picked?' · '+items[0].q.options[picked]:'');
      gap.setAttribute('aria-label','查看第 '+n+' 空'+(picked?'，已选 '+items[0].q.options[picked]:''));
      gap.setAttribute('aria-pressed',String(n===item.n));
      gap.dataset.result=graded()?(picked===items[n-items[0].n].q.key?'correct':'wrong'):'';
    }
    for (const row of work.querySelectorAll('.sa-marked')) row.classList.remove('sa-marked');
    if (graded()) {
      for (const i of item.source.indexes) materialTarget(item,i)?.classList.add('sa-marked');
    }
    if (move && (part==='cloze'||graded())) locate(materialTarget(item,item.source.indexes[0]));
  }
  function question(move=false) {
    const item=current(),panel=$('[data-sa-question]');
    const selected=state.answers[item.n];
    for (const [i,number] of [...work.querySelectorAll('[data-index]')].entries()) {
      const q=items[i],chosen=state.answers[q.n];
      const result=graded()?(correct(q,state.answers)?'correct':'wrong'):chosen?'chosen':'';
      number.dataset.result=result;
      number.setAttribute('aria-current',String(i===index));
      number.setAttribute('aria-label','第 '+q.n+' 题，'+(result==='correct'?'答对':!chosen?'未答':result==='wrong'?'答错':'已答'));
    }
    panel.innerHTML=choicesHTML(item,state.answers,graded());
    panel.scrollTop=0;
    action('prev').disabled=index===0;
    const next=action('next');
    const firstMissing=items.findIndex(q=>!state.answers[q.n]);
    const last=index===items.length-1;
    next.disabled=last && (graded() || firstMissing<0 || firstMissing===index);
    const label=last && !graded() && firstMissing>=0?'回到未答题':'下一题';
    next.innerHTML=label+icon('right',16);
    $('.sa-move span').textContent=selected?'已选 '+selected:'未答';
    activeArticle(move);
    refresh();
  }
  function navigate(i,focus=false) {
    if (i<0||i>=items.length) return;
    index=i;
    pane('response');
    question(true);
    if (focus) $('[data-sa-question] h2').focus({preventScroll:true});
  }
  function pick(letter) {
    const item=current(),answers={...state.answers};
    if (graded()||confirming||letter && !item.letters.includes(letter)) return;
    if (!letter || answers[item.n]===letter) delete answers[item.n];
    else {
      if (part==='cloze' && Object.values(answers).includes(letter)) return;
      answers[item.n]=letter;
    }
    const panel=$('[data-sa-question]'),top=panel.scrollTop;
    stage({answers});
    question();
    panel.scrollTop=top;
    const focused=letter?$('[data-choice="'+letter+'"]'):$('[data-sa-question] h2');
    focused.focus({preventScroll:true});
  }
  function renderReading() {
    const material=$('[data-sa-material]');
    material.innerHTML=readingHTML(task);
    const options=$('.sa-index');
    options.innerHTML=items.map((q,i)=>'<button type="button" data-index="'+i+'">'+q.n+'</button>').join('');
    if (graded()&&wordLookup) {
      const scope=view.signal;
      attachReadingWords({root:material,paper:{id:paper.id,reading:{blocks:[task.block]}},title:name,signal:scope,
        open:(term,context,title)=>wordLookup(term,{...context,number:current().n},title,()=>!scope.aborted&&alive())});
      const lookup=material.querySelector('.reading-switch');
      if (lookup) {
        $('.sa-panel-title').append(lookup);
        const toggle=lookup.querySelector('button');
        const hint=()=>{lookup.querySelector('small').textContent=toggle.getAttribute('aria-pressed')==='true'?'点原文单词查义':'可查原文单词';};
        toggle.addEventListener('click',hint,{signal:scope});
        hint();
      }
    }
    const first=graded()?items.findIndex(q=>!correct(q,state.answers)):items.findIndex(q=>!state.answers[q.n]);
    index=Math.max(0,first);
    question(true);
    pane(graded()?'response':'source');
  }

  function renderWriting() {
    const scope=view.signal;
    const prompt=$('[data-sa-material]');
    prompt.innerHTML='<p class="sa-task" lang="'+(part==='writing'?'en':'zh-CN')+'">'+esc(task.prompt)+'</p>';
    const editor=$('.sa-composition'),done=graded();
    editor.innerHTML='<div class="sa-panel-title"><h2><label for="sa-writing">'+(done?'我的修订稿':'英文作答')+'</label></h2>'+
      '<button type="button" data-sa="download">下载作答</button></div>'+
      (done?'<details class="sa-original"><summary>提交的原稿 · '+englishWords(state.draft)+' 词</summary><p lang="en">'+esc(state.draft)+'</p></details>':'')+
      '<textarea id="sa-writing" lang="en" aria-describedby="sa-count" maxlength="10000" spellcheck="false" autocomplete="off" autocorrect="off"'+
      ' placeholder="'+(part==='writing'?'在这里写下你的作文…':'在这里写下你的译文…')+'"></textarea>'+
      '<div class="sa-task-count"><span id="sa-count"></span><small></small></div>'+
      (done?'<div class="sa-checker"></div>':'<p class="sa-guide">提交后可对照'+(part==='writing'?'范文':'参考译文')+'，另存修订稿并在本机校对。</p>');
    const edit=$('#sa-writing');
    edit.value=(done?state.revision:undefined)??state.draft;
    function wordCount(){
      $('#sa-count').textContent=writingCount(edit.value,guide);
      $('.sa-task-count small').textContent=edit.value.length>=9000?edit.value.length+' / 10000 字符':'';
      $('.sa-composition [data-sa="download"]').disabled=!(edit.value || state.draft);
    }
    edit.oninput=()=>{
      stage(done?{revision:edit.value}:{draft:edit.value});
      wordCount();
    };
    wordCount();
    if (!done) return;
    // 只有提交后才能加载范文和校对模块。修订写入本专项独立的 revision，初稿始终保留。
    prompt.insertAdjacentHTML('beforeend','<div class="sa-originals paper-history"><details class="ref-details" data-print><summary>印刷原卷</summary><div data-fullpdf></div></details></div>');
    attachReference({root:$('.sa-originals'),part,field:paper[part],paper,signal:scope,open:false});
    const ref=$('[data-sample]');
    if (ref) {
      $('.sa-originals').prepend(ref);
      action('source').textContent=part==='writing'?'题目与范文':'题目与译文';
    }
    const checker=$('.sa-checker');
    import('./writing-check.js').then(({mountWritingCheck})=>{
      if (!scope.aborted) mountWritingCheck({host:checker,edit,signal:scope});
    }).catch(()=>{
      if (!scope.aborted) checker.textContent='本机校对暂未加载，仍可手动修订。';
    });
  }
  function render() {
    view?.abort();
    view=new AbortController();
    root.innerHTML=frame(task,name,graded());
    work=root.firstElementChild;
    if (reading) renderReading();
    else {renderWriting();pane('source');}
    work.onclick=onAction;
    refresh();
    // 机型、安全区域和主站收起侧栏后可用高度都不同，按实际内容起点分配左右两栏。
    size();
  }
  function size(){
    if (!alive()) return;
    const top=Math.max(0,Math.round(work.getBoundingClientRect().top+window.scrollY));
    work.style.setProperty('--sa-top',top+'px');
  }
  async function confirmStage(kind) {
    if (confirming || kind==='submit' && !available()) return;
    confirming=true;
    refresh();
    const reload=kind==='reload',redo=kind==='redo';
    const count=reading?items.length-progress():0;
    const detail=reload?'本页尚未保存的作答会被替换。需要保留时请先下载。':
      redo?'重新开始将清空这次专项的作答和结果。整卷成绩与错题本不受影响。':
      reading?('已作答 '+progress()+' 题'+(count?'，还有 '+count+' 题未答。':'。')+'提交后可核对答案和原句。'):
      '提交后保留原稿，可以对照参考内容，在修订稿上校对。';
    const localOnly=!!store.problem || transient;
    const title=reload?'读取另一页的记录？':redo?'重新练习这篇题？':localOnly?'只在本页提交？':'提交本次练习？';
    const details=localOnly&&!reload?detail+' 本页记录未保存，离开后会丢失。':detail;
    const choice=await decision(work,signal,title,details,reload?'确认读取':redo?'重新开始':'确认提交',!reload&&!redo&&!!count);
    if (!alive()) return;
    try {
      if (choice==='goto') {
        navigate(items.findIndex(q=>!state.answers[q.n]),true);
        return;
      }
      if (choice!=='confirm') return;
      if (reload) {
        store.discard();
        if (store.problem) {toast?.('新版记录无法读取，已保留本页作答。');return;}
        state=store.data;
        transient=false;
      } else {
        const now=Date.now();
        const next=redo?fresh(state.round+1):{...state,submittedAt:now,updatedAt:now,right:score(items,state.answers)};
        if (!localOnly && !(await store.save(next))) {
          if (alive()) toast?.('本次操作未保存，当前作答仍在本页。');
          return;
        }
        if (!alive()) return;
        if (localOnly) transient=true;
        state=next;
      }
      render();
      work.querySelector('h1').focus({preventScroll:true});
    } finally {
      confirming=false;
      refresh();
    }
  }
  function onAction(event) {
    const trigger=event.target.closest('button');
    if (!trigger || trigger.disabled || trigger.closest('dialog')) return;
    const {sa,index:i,gap,choice,saRef}=trigger.dataset;
    if (sa==='download') {download(task,state,paper.id);return;}
    if (confirming) return;
    if (sa==='back') {back();return;}
    if (sa==='submit'||sa==='redo'||sa==='reload') {void confirmStage(sa);return;}
    if (sa==='save') {
      store.save(state).then(ok=>{if (ok) transient=false;refresh();});
      return;
    }
    if (sa==='source'||sa==='response') {
      pane(sa);
      if (sa==='source'&&reading) activeArticle(true);
      if (sa==='response'&&!reading) $('#sa-writing').focus({preventScroll:true});
      return;
    }
    if (!reading) return;
    if (i!==undefined) {navigate(Number(i));return;}
    if (choice || sa==='remove') {pick(choice||'');return;}
    if (sa==='prev') {navigate(index-1,true);return;}
    if (sa==='next') {navigate(index+1<items.length?index+1:items.findIndex(q=>!state.answers[q.n]),true);return;}
    if (gap) {navigate(Number(gap)-items[0].n,visibleTab());return;}
    if (saRef!==undefined && graded()) {
      pane('source');
      locate(materialTarget(current(),Number(saRef)));
      if (visibleTab()) $('[data-sa-material]').focus({preventScroll:true});
    }
  }
  render();
  const resize=new ResizeObserver(size);
  const mast=document.querySelector('.mast');
  if (mast) resize.observe(mast);
  window.addEventListener('resize',size,{signal});
  window.addEventListener('storage',e=>{
    if (e.key!==null && e.key!==store.key) return;
    store.changed();refresh();
  },{signal});
  const flush=()=>{if (!transient && store.dirty) store.flush();};
  window.addEventListener('pagehide',flush,{signal});
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='hidden') flush();
    else { store.changed();refresh(); }
  },{signal});
  signal.addEventListener('abort',()=>{
    resize.disconnect();
    view.abort();
    flush();
  },{once:true});
}

