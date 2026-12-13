import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {wordHints} from './lexicon.mjs';
import {orderedWords,wordKey,dueWords,dueAt,intervalText,wordRatings,wordsCsv} from './word-review.mjs';
import {selectAnkiWords,ankiText,ankiArchive} from './anki-export.mjs';
import {sameSpelling,recallParts,recallClue} from './word-recall.mjs';
import {mountPronunciation} from './pronunciation.mjs';

export function downloadFile(blob,name) {
  const url=URL.createObjectURL(blob);
  const anchor=document.createElement('a');
  anchor.href=url;anchor.download=name;
  document.body.append(anchor);anchor.click();anchor.remove();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
}

export function createWordbook({root,dialog,openModal,closeModal,toast,words,commit,commitBatch,canLocate,searchExamples,example,origin,isVisible,scheduleUpdate}) {
  let filter='',dueOnly=false,limit=40,reviewId=0;
  const originalWord=new WeakMap();
  const current = key => Object.hasOwn(words(),key) ? words()[key] : null;
  const body=dialog.querySelector('#dialog-body');
  // 等待其他标签释放写锁时，用户仍可关闭弹窗。旧任务只对原来的表单生效。
  const owns=node=>isVisible()&&dialog.open&&node.isConnected&&body.contains(node);
  const action=(label,id,style='quiet',key='',glyph='')=>
    `<button type="button" data-wb="${id}" data-key="${esc(key)}" class="${style}">${glyph?icon(glyph,17):''}${esc(label)}</button>`;
  function status(word) {
    if(!word.review)return '新词';
    const time=dueAt(word);
    if(time<=Date.now())return '待复习';
    const d=new Date(time);
    return time-Date.now()<86400000?intervalText(time)+'复习':(d.getMonth()+1)+' 月 '+d.getDate()+' 日复习';
  }
  function visibleWords(){
    const all=orderedWords(words()),query=wordKey(filter);
    return (dueOnly?dueWords(all):all).filter(w=>!query||wordKey([w.term,w.meaning,w.lessonTitle].join(' ')).includes(query));
  }
  function items(){
    const target=root.querySelector('[data-words]');
    if(!target)return;
    const rows=visibleWords(),query=wordKey(filter);
    target.innerHTML=rows.length?`<div class="vocabulary-list wordbook-list">${rows.slice(0,limit).map(w=>{
      const k=wordKey(w.term);
      return `<article class="vocab-row"><div class="wordbook-copy"><div class="term-line"><button type="button" data-act="atlas" data-term="${esc(w.term)}" class="atlas-term" lang="en" title="查看图词与例句">${esc(w.term)}</button><small>${esc(status(w))}</small></div>
        ${w.meaning?'<span>'+esc(w.meaning)+'</span>':''}${w.lessonTitle?'<small>'+esc(w.lessonTitle)+'</small>':''}</div>
        <div class="word-actions">${canLocate(w)?action('回原句','origin','quiet',k,w.reading?'vocab':'wave'):''}${action('搜原句','examples','quiet',k)}${action('编辑','edit','quiet',k)}</div></article>`;
    }).join('')}</div>${rows.length>limit?action('再显示 '+Math.min(40,rows.length-limit)+' 个','more','quiet'):''}`:
    '<div class="wordbook-empty"><p>'+(query?'没有找到这个词。':'没有到期的生词。')+'</p>'+action('显示全部','reset')+'</div>';
    root.querySelector('[data-word-count]').textContent=rows.length+' 个词条';
    const exporter=root.ownerDocument.querySelector('#page-title [data-wb=anki]');
    if(exporter)exporter.disabled=!rows.length;
  }
  function exportAnki(){
    const {rows,skipped,large}=selectAnkiWords(visibleWords());
    const scope=dueOnly||wordKey(filter)?'当前筛选结果':'全部生词';
    const note=skipped?'已跳过 '+skipped+' 条重复或不完整的词条。':'';
    const unavailable=large?'词本较大，建议下载 TXT，或缩小筛选范围后再导出卡包。':
      !globalThis.isSecureContext?'当前连接仅支持 TXT。使用 HTTPS 打开听页可生成卡包。':
      !globalThis.Worker||!globalThis.crypto?.subtle?'当前浏览器仅支持 TXT。':'';
    openModal('anki-export','导出到 Anki',`<p class="dialog-copy">${scope} · ${rows.length} 张卡片。${note}</p>
      ${rows.length?`<p class="dialog-copy">正面是英文，背面是释义和出处。文件在本机生成，不含录音、笔记或复习进度。</p>
      <p class="dialog-copy">用 Anki 打开 .apkg 即可导入。也可在 Anki 中导入 TXT，选择基础卡片并允许 HTML。</p>
      <p class="word-status" role="status">${unavailable}</p>
      <div class="dialog-actions">
        <button type="button" class="${unavailable?'primary':'outline'}" data-anki="txt">下载 TXT</button>
        ${unavailable?'':'<button type="button" class="primary" data-anki="apkg">下载卡包</button>'}
      </div>`:'<p class="dialog-copy">请补全英文和释义后再导出。</p>'}`);
    if(!rows.length)return;
    const msg=body.querySelector('[role=status]'),pack=body.querySelector('[data-anki=apkg]');
    const name='听页-生词-'+rows.length+'张';
    body.querySelector('[data-anki=txt]').onclick=()=>{
      if(owns(msg))downloadFile(ankiText(rows),name+'.txt');
    };
    if(!pack)return;
    let archive;
    pack.onclick=async()=>{
      if(!owns(pack)||pack.disabled)return;
      const cancel=new AbortController();
      const stop=()=>{if(!owns(pack))cancel.abort();};
      dialog.addEventListener('close',stop);
      pack.disabled=true;
      msg.textContent='正在本机生成卡包，关闭窗口可取消。';
      try{
        archive??=await ankiArchive(rows,cancel.signal);
        if(!owns(pack))return;
        downloadFile(archive,name+'.apkg');
        msg.textContent='卡包已生成，请在下载列表中查看。';
      }catch{
        if(owns(pack))msg.textContent='卡包生成失败。可以重试，或直接下载 TXT。';
      }finally{
        dialog.removeEventListener('close',stop);
        if(owns(pack))pack.disabled=false;
      }
    };
  }
  function show(){
    if(!isVisible())return;
    const list=orderedWords(words()),now=Date.now(),due=dueWords(list,now);
    // 新词和已经到期的卡片不挡住下一张卡的定时刷新。
    let next=Infinity;
    for(const word of list){
      const at=dueAt(word);
      if(at>now&&at<next)next=at;
    }
    scheduleUpdate?.(Number.isFinite(next)?next:null);
    const exporter=root.ownerDocument.querySelector('#page-title [data-word-exports]');
    if(exporter)exporter.hidden=!list.length;
    if(!list.length){
      filter='';dueOnly=false;limit=40;
      root.innerHTML=`<div class="wordbook-empty study-in">
        <div class="first-words"><h2>从原句里记单词</h2><p>精听时点词收藏，复习时再听一遍它出现的原句。</p>
        <div class="learn-actions"><button class="primary" data-act="go-studio" type="button">${icon('studio',18)}去精听</button>${action('添加生词','new','quiet','','plus')}${action('导入词表','import')}</div></div>
        <button type="button" class="atlas-cover" data-act="atlas">
          <img src="/atlas/library.webp" width="104" height="104" alt="">
          <span><strong>图解词汇</strong><small>看图猜词，读双语例句。可按高中、四级或话题选词，也能导入自己的词表。</small></span>${icon('right',18)}
        </button><a href="/atlas/NOTICE.txt" target="_blank" rel="noopener" class="atlas-source">Word Atlas contributors · CC BY 4.0</a></div>`;
      return;
    }
    root.innerHTML=`<div class="learn-callout">
      <div><h2>${due.length?'待复习 '+due.length+' 个词':'本轮已完成'}</h2>
      <p>${due.length?'回想词义，或根据释义和例句练拼写。':'下一次复习在 '+esc(intervalText(next,now))+'。'}</p></div>
      <div class="learn-actions"><button class="quiet" data-act="atlas" type="button">图解词汇</button>${action(due.length?'原句拼写':'加练拼写','spell','outline')}
        ${due.length?action('开始复习','review','primary','','repeat'):action('添加生词','new','primary','','plus')}</div></div>
      <div class="learn-toolbar"><label class="learn-search">${icon('search',18)}<input type="search" aria-label="搜索生词" placeholder="查单词、释义或出处" value="${esc(filter)}" data-word-search></label>
      <button type="button" data-wb="due" class="chip ${dueOnly?'active':''}" aria-pressed="${dueOnly}">待复习</button>
      <small data-word-count role="status"></small>${due.length?action('添加生词','new','quiet','','plus'):''}</div><div data-words></div>`;
    const search=root.querySelector('[data-word-search]');
    search.oninput=()=>{filter=search.value;limit=40;items();};
    items();
  }
  function edit(key='',prior=key?current(key):null,draft=prior) {
    if(key&&!prior){show();return;}
    openModal('word-editor',prior?'编辑生词':'添加生词',`<form id="edit-vocab">
      <label class="field">英文单词或短语<input name="term" type="text" maxlength="120" required lang="en" value="${esc(draft?.term)}" autocomplete="off"></label>
      <div data-phonetics hidden></div>
      <div class="word-glosses" data-glosses hidden><small role="status"></small><div data-meanings></div></div>
      <label class="field">中文释义${/[\n\r]/.test(draft?.meaning)?
        `<textarea name="definition" maxlength="240" rows="3" required autocomplete="off">${esc(draft.meaning)}</textarea>`:
        `<input name="definition" maxlength="240" required value="${esc(draft?.meaning)}" autocomplete="off">`}</label>
      <p class="word-status" role="alert"></p><div class="dialog-actions">
      ${prior?action('移除','remove','quiet danger',key):''}<button type="button" class="quiet" data-act="close-dialog">取消</button>
      <button class="primary" type="submit">${prior?'保存':'加入生词本'}</button></div></form>`);
    const form=body.querySelector('form'), msg=body.querySelector('[role=alert]');
    wordHints(form,form.elements.term,form.elements.definition);
    if(prior)originalWord.set(form,prior);
    const canWrite=()=>owns(form);
    const controls=form.querySelectorAll('input,textarea,button[type=submit],[data-wb=remove]');
    const pending=value=>{
      form.setAttribute('aria-busy',String(value));
      for(const el of controls)el.disabled=value;
    };
    form.onsubmit=async e=>{
      e.preventDefault();
      if(!canWrite()||form.getAttribute('aria-busy')==='true')return;
      const term=form.elements.term.value.trim(),meaning=form.elements.definition.value.trim(),k=wordKey(term);
      if(!/[A-Za-z]/.test(term)||!meaning||['constructor','prototype','__proto__'].includes(k)){
        msg.textContent='请填写英文单词或短语，以及中文释义。';return;
      }
      pending(true);
      try{
        const value={lessonId:'',lessonTitle:'',lineId:'',at:Date.now(),...prior,term,meaning};
        // 修改释义和大小写保留复习记录；替换为另一个词时不移植老词的记忆状态。
        if(key&&key!==k){delete value.review;delete value.reading;value.lineId='';value.lessonId='';value.lessonTitle='';}
        await commit({key,prior,nextKey:k,value,canWrite});
        if(!canWrite())return;
        closeModal();filter='';dueOnly=false;show();toast(prior?'已更新生词':'已加入生词本');
      }catch(error){if(canWrite())msg.textContent=error.message;}
      finally{if(canWrite())pending(false);}
    };
    form.elements.term.focus();
  }
  function remove(key) {
    // 比较打开编辑器那一刻的版本。确认删除时若重新读取最新值，会误删另一页刚改过的词。
    const form=body.querySelector('#edit-vocab'),prior=originalWord.get(form);
    if(!prior||wordKey(prior.term)!==key)return;
    const draft={term:form.elements.term.value,meaning:form.elements.definition.value};
    openModal('word-remove','移出生词本？',`<p class="dialog-copy">将移除 <strong lang="en">${esc(prior.term)}</strong> 和这个词的复习记录。</p>
      <div class="dialog-actions"><button class="outline" type="button" data-cancel-remove>取消</button><button class="primary" type="button" data-confirm-remove>确认移除</button></div><p role="alert"></p>`);
    body.querySelector('[data-cancel-remove]').onclick=()=>edit(key,prior,draft);
    const confirm=body.querySelector('[data-confirm-remove]'),canWrite=()=>owns(confirm);
    confirm.onclick=async()=>{
      if(!canWrite()||confirm.disabled)return;
      confirm.disabled=true;
      try{
        await commit({key,prior,canWrite});
        if(!canWrite())return;
        closeModal();show();toast('已移出生词本');
      }catch(e){if(canWrite())body.querySelector('[role=alert]').textContent=e.message;}
      finally{if(canWrite())confirm.disabled=false;}
    };
  }
  function review(spelling=false){
    // 一轮至多二十张，每个词只出现一次。关闭后未评分的词仍在待复习中。
    const all=orderedWords(words()),due=dueWords(all);
    const extra=spelling&&!due.length;
    // 加练只能抽取已经安排过的词，绝不提前重排到期时间。
    if(extra)for(let i=0;i<Math.min(20,all.length);i++){
      const j=i+Math.floor(Math.random()*(all.length-i));
      [all[i],all[j]]=[all[j],all[i]];
    }
    const queue=(extra?all:due).slice(0,20).map(w=>wordKey(w.term));
    if(!queue.length){show();return;}
    const id=++reviewId;
    const active=()=>reviewId===id&&dialog.open&&dialog.dataset.kind==='word-review'&&isVisible();
    let cursor=0,count=0,hits=0;
    function card(){
      if(!isVisible())return;
      while(cursor<queue.length&&(!current(queue[cursor])||!extra&&dueAt(current(queue[cursor]))>Date.now()))cursor++;
      if(cursor>=queue.length){
        const left=dueWords(orderedWords(words())).length;
        const summary=spelling?'拼对了 '+hits+' / '+count+' 个词':'已复习 '+count+' 个词';
        openModal('word-review',extra?'加练完成':'本轮复习完成',`<div class="wb-done"><span class="learn-emblem">${icon('check')}</span><p>${summary}，${extra?'原复习时间不变':left?'还有 '+left+' 个待复习':'新的复习时间已保存'}。</p></div>
          <div class="dialog-actions">${left?action('继续复习',spelling?'spell':'review','primary'):''}<button type="button" class="${left?'quiet':'primary'}" data-act="close-dialog">返回生词本</button></div>`);
        body.querySelector('button').focus();return;
      }
      const key=queue[cursor],word=current(key);
      const front=spelling?`<form class="wb-spell">
          <label class="field"><span>英文拼写</span><input name="answer" lang="en" maxlength="180" required
            autocomplete="off" autocorrect="off" autocapitalize="none" spellcheck="false" enterkeyhint="done" placeholder="填入单词或短语"></label>
          <div class="learn-actions"><button type="button" class="quiet" data-giveup>想不起来</button>
          <button type="submit" class="primary" data-turn>核对拼写</button></div></form>`:
        '<p>先在心里想一遍它的意思。</p><button type="button" class="primary" data-turn>查看释义</button>';
      openModal('word-review',extra?'加练拼写':spelling?'原句拼写':'生词复习',`<div class="wb-card">
        <div class="wb-progress"><progress max="${queue.length}" value="${cursor}" aria-label="本轮进度"></progress><span>${cursor+1} / ${queue.length}</span></div>
        <h3 lang="${spelling?'zh-CN':'en'}" tabindex="-1" class="${spelling?'wb-clue':''}">${esc(spelling?recallClue(word):word.term)}</h3>
        <div data-phonetics hidden></div>
        <div class="wb-back"><div data-feedback></div><div data-context></div><div data-replay></div><div data-face>${front}</div></div></div>`);
      const phonetics=body.querySelector('[data-phonetics]');
      if(!spelling)mountPronunciation(phonetics,word.term);
      dialog.scrollTop=0;
      const back=body.querySelector('.wb-back'),face=back.querySelector('[data-face]'),context=back.querySelector('[data-context]');
      const progress=back.querySelector('[data-feedback]'),title=body.querySelector('h3');
      let revealed=false,correct=false,cue;
      function present(){
        if(!cue?.text||!owns(back))return;
        const blanks=!revealed&&recallParts(cue.text,word.term);
        if(!revealed&&!blanks)return;
        context.innerHTML='<blockquote lang="en">'+(revealed?esc(cue.text):blanks.map(esc).join('<span class="wb-blank" aria-label="填空">____</span>'))+'</blockquote>';
        const replay=back.querySelector('[data-replay]');
        if(cue.replay&&!replay.childElementCount){
          replay.innerHTML='<button type="button" class="quiet" aria-pressed="false">'+icon('play',16)+'听原句</button><small role="status"></small>';
          cue.replay(replay.firstElementChild,replay.lastElementChild);
        }
      }
      function loadExample(){
        if(canLocate(word))example(word).then(row=>{
          if(active()&&context.isConnected){cue=row;present();}
        }).catch(()=>{ /* 原句不可用时仍可根据释义完成复习。 */ });
      }
      function next(){
        if(!active()||!owns(back))return;
        if(correct)hits++;
        cursor++;count++;card();
      }
      async function reveal(answer){
        if(revealed||!owns(face))return;
        revealed=true;
        if(spelling){
          correct=sameSpelling(answer,word.term);
          title.lang='en';title.className='';title.textContent=word.term;
          mountPronunciation(phonetics,word.term);
          const label=correct?'拼写正确':answer?'你的拼写 · '+answer:'再记一次';
          progress.innerHTML='<p class="wb-result '+(correct?'is-right':'')+'" role="status">'+esc(label)+'</p>';
          present();
        }else loadExample();
        progress.insertAdjacentHTML('beforeend','<p class="wb-meaning">'+esc(word.meaning||'还没有填写释义')+'</p>');
        if(extra){
          face.innerHTML='<p>本次加练不改变复习时间。</p><button type="button" class="primary" data-next>'+ (cursor+1===queue.length?'查看结果':'下一个词')+'</button>';
          face.lastElementChild.onclick=next;face.lastElementChild.focus();return;
        }
        face.innerHTML='<p role="status">正在安排复习时间…</p>';
        const status=face.querySelector('[role=status]');
        try{
          const choices=await wordRatings(word);
          if(!active()||!back.isConnected)return;
          status.textContent='回想得怎么样？';
          const grades=document.createElement('div');
          grades.className='wb-grades';
          grades.innerHTML=choices.map(x=>`<button type="button" data-rating="${x.grade}"><strong>${x.name}</strong><small>${esc(x.interval)}</small></button>`).join('');
          const canWrite=()=>active()&&owns(grades);
          let busy=false;
          grades.onclick=async event=>{
            const grade=Number(event.target.closest('[data-rating]')?.dataset.rating);
            if(!grade||busy||!canWrite())return;
            busy=true;
            try{
              // 用实际作答时刻排程，防止翻面后停留很久，刚评分就立刻过期。
              const selected=(await wordRatings(word)).find(x=>x.grade===grade);
              if(!canWrite())return;
              await commit({key,prior:word,nextKey:key,value:{...word,review:selected.card},canWrite});
              if(!canWrite())return;
              next();
            }catch(e){status.textContent=e.message;busy=false;}
          };
          back.append(grades);
          grades.querySelector(correct?'[data-rating="3"]':'button').focus({preventScroll:true});
        }catch(e){
          if(!active())return;
          status.textContent='排程未能载入，本词未记为已复习。'+(e.message.includes('本机时间')?e.message:'');
          const b=document.createElement('button');b.className='outline';b.textContent='重试';b.onclick=card;back.append(b);
        }
      }
      if(spelling){
        const form=face.querySelector('form'),input=form.elements.answer;
        form.onsubmit=event=>{event.preventDefault();if(input.value.trim())reveal(input.value.trim());};
        face.querySelector('[data-giveup]').onclick=()=>reveal('');
        loadExample();input.focus({preventScroll:true});
      }else{
        const turn=face.querySelector('[data-turn]');
        turn.onclick=()=>reveal('');turn.focus();
      }
    }
    card();
  }
  dialog.addEventListener('keydown',event=>{
    if(dialog.dataset.kind!=='word-review'||event.repeat||event.isComposing||event.altKey||event.ctrlKey||event.metaKey||event.target.closest('input,textarea'))return;
    if(/^[1-4]$/.test(event.key)){event.preventDefault();body.querySelector('[data-rating="'+event.key+'"]')?.click();}
  });
  dialog.addEventListener('close',()=>{
    if(dialog.open)return;
    if(reviewId&&isVisible()&&root.querySelector('[data-words]')){reviewId=0;show();}
    else reviewId=0;
  });
  async function chooseFile(el){
    el.disabled=true;
    try{
      const {openWordImport}=await import('./word-import.js');
      if(!isVisible()||!el.isConnected||dialog.open)return;
      await openWordImport({dialog,openModal,closeModal,toast,words,commitBatch,isVisible,
        onDone:()=>{if(isVisible()){filter='';dueOnly=false;limit=40;show();}}});
    }catch{
      if(isVisible())toast('词表导入工具没有载入，请重新加载后再试。');
    }finally{el.disabled=false;}
  }
  function act(el){
    const key=el.dataset.key;
    switch(el.dataset.wb){
      case 'origin': if(current(key))origin(current(key));break;
      case 'examples': if(current(key))searchExamples(current(key).term);break;
      case 'edit': edit(key);break;
      case 'remove': remove(key);break;
      case 'new': edit();break;
      case 'import': chooseFile(el);break;
      case 'anki': exportAnki();break;
      case 'review': review();break;
      case 'spell': review(true);break;
      case 'more': limit+=40;items();break;
      case 'due': dueOnly=!dueOnly;limit=40;show();root.querySelector('[data-wb=due]').focus();break;
      case 'reset': filter='';dueOnly=false;limit=40;show();break;
    }
  }
  function find(term){
    filter=term;limit=40;dueOnly=false;
    show();
    root.querySelector('[data-word-search]')?.focus({preventScroll:true});
  }
  return {show,act,review,find,exportWords:()=>{
    const csv=wordsCsv(orderedWords(words()));
    downloadFile(new Blob([csv],{type:'text/csv;charset=utf-8'}),'听页-生词与短语.csv');
  }};
}
