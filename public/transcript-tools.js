import { escapeHtml } from './html.js';
import { formatTime } from './player.js';
import { wordStart } from './word-follow.js';

// 输入法可能产生全角字符、弯引号或额外空格，只统一检索用的副本，不改原句显示。
export function transcriptSearchText(text){
  return String(text??'').normalize('NFKC').toLowerCase().replace(/[‘’]/g,"'")
    .replace(/[‐‑]/g,'-').replace(/\s+/g,' ').trim();
}

export function bindTranscriptTools({getLesson,player,audio,getPrefs,persist,openModal,closeModal,wordDialog,followQuestion,locate}) {
  const by=id=>document.getElementById(id);
  const list=by('sentences'), menu=by('reading-settings'), studio=by('studio');
  const bar=by('transcript-context'), label=by('transcript-context-label');
  const contextButton=bar.querySelector('button');
  let lookup=false, selection=null, cursor=null, revealQuestions=false;
  const setting=name=>menu.querySelector('[data-reading="'+name+'"]');

  function showControls() {
    const prefs=getPrefs();
    setting('lookup').setAttribute('aria-pressed', String(lookup));
    setting('lookup-pause').setAttribute('aria-pressed', String(prefs.lookupPause!==false));
    const onlyText=prefs.transcriptOnly===true && !revealQuestions;
    setting('text-only').setAttribute('aria-pressed',String(onlyText));
    studio.classList.toggle('transcript-only',onlyText);
    bar.hidden=!lookup && !selection;
    label.textContent=selection ? selection.text : lookup ? '点原文中的词查看释义' : '';
    contextButton.textContent=selection ? '收藏所选词组' : '结束取词';
  }
  function hideMenu() {
    menu.open=false;
    menu.querySelector('summary').focus({preventScroll:true});
  }
  function englishSelection(){
    const sel=window.getSelection();
    if(!sel?.rangeCount || sel.isCollapsed) return null;
    const range=sel.getRangeAt(0);
    const english=node=>(node.nodeType===1?node:node.parentElement)?.closest('#sentences .en');
    const en=english(range.startContainer), text=sel.toString().trim().replace(/\s+/g,' ');
    if(!en || en!==english(range.endContainer) || !/^[A-Za-z][\s\S]{0,119}$/.test(text)) return null;
    return {text,line:Number(en.closest('.sentence').dataset.line),lesson:getLesson()};
  }
  document.addEventListener('selectionchange',()=>{
    if(!list.getClientRects().length || by('dialog').open) return;
    const next=englishSelection();
    if(next?.text===selection?.text&&next?.line===selection?.line&&next?.lesson===selection?.lesson)return;
    selection=next;
    showControls();
  });
  function clearSelection(){
    selection=null;
    cursor?.classList.remove('word-cursor');cursor=null;
    showControls();
  }
  // 同一行号在另一份卷中对应完全不同的句子，切换来源后不能沿用旧的收藏目标。
  window.addEventListener('hashchange',clearSelection);
  document.addEventListener('tingye:listen-mode',clearSelection);
  function lookupTerm(text,line,wordIndex){
    const s=getLesson()?.sentences[line];
    if(!s || !text) return;
    if(getPrefs().lookupPause!==false){player.cancelGap();audio.pause();}
    if(selection){window.getSelection()?.removeAllRanges();clearSelection();}
    wordDialog(text,s.id,wordIndex);
  }
  function useToken(token,forceLookup=false){
    const line=Number(token.closest('.sentence').dataset.line), lesson=getLesson();
    if(!lesson?.sentences[line]) return;
    if(lookup || forceLookup){lookupTerm(token.textContent,line,Number(token.dataset.wordIndex));return;}
    const to=wordStart(lesson,line,token);
    followQuestion(line);
    // 同一个原声播放器先选择句边界，再定位至词首。单句循环和已有训练回调仍可管理句尾。
    player.goLine(line,false);
    player.seek(to);
    player.start();
  }
  list.addEventListener('click',e=>{
    const token=e.target.closest('[data-word-index]');
    if(englishSelection()) {e.stopPropagation();return;}
    if(!token) return;
    e.stopPropagation();
    if(menu.open)menu.open=false;
    useToken(token);
  });
  list.addEventListener('contextmenu',e=>{
    // 触屏保留系统的选区拖柄；选好短语后，由原文底部的按钮收藏。
    if(e.pointerType==='touch')return;
    const pick=englishSelection(), token=e.target.closest('[data-word-index]') || (cursor?.isConnected && cursor.closest('.sentence')===e.target.closest('.sentence') ? cursor:null);
    if(!pick && !token)return;
    e.preventDefault();
    if(pick)lookupTerm(pick.text,pick.line);
    else useToken(token,true);
  });
  list.addEventListener('focusout',e=>{
    if(!cursor || e.relatedTarget?.closest?.('.sentence')===cursor.closest('.sentence'))return;
    cursor.classList.remove('word-cursor');cursor=null;
  });
  list.addEventListener('keydown',e=>{
    const row=e.target.closest('.sentence'), en=row?.querySelector('.en');
    if(!en?.firstElementChild)return;
    if(e.key==='Escape'&&cursor){
      e.preventDefault();e.stopPropagation();clearSelection();
    }else if((e.key==='ArrowLeft'||e.key==='ArrowRight')&&!e.shiftKey&&!e.ctrlKey&&!e.altKey&&!e.metaKey){
      e.preventDefault();e.stopPropagation();
      const old=cursor?.parentElement===en?cursor:null;
      cursor?.classList.remove('word-cursor');
      cursor=e.key==='ArrowRight' ? old?.nextElementSibling || old || en.firstElementChild :
        old?.previousElementSibling || old || en.lastElementChild;
      cursor.classList.add('word-cursor');
      cursor.scrollIntoView({block:'nearest',inline:'nearest'});
      by('word-navigation-status').textContent=cursor.textContent;
    }else if(cursor?.parentElement===en && (e.key==='Enter' || (e.key==='F10' && e.shiftKey))){
      e.preventDefault();e.stopPropagation();useToken(cursor,e.key==='F10');
    }
  });

  function searchArticle(){
    const lesson=getLesson();
    if(!lesson)return;
    hideMenu();
    openModal('transcript-search','搜索本篇原文','<label class="field">英文或中文<input id="transcript-query" type="search" autocomplete="off" maxlength="160" placeholder="输入词、短语或译文"></label><p id="transcript-count" role="status"></p><div id="transcript-results"></div>');
    const input=by('transcript-query'),results=by('transcript-results'),count=by('transcript-count');
    const text=lesson.sentences.map(s=>[transcriptSearchText(s.en),transcriptSearchText(s.zh)]);
    function render(){
      const query=transcriptSearchText(input.value);
      const hits=query ? text.flatMap((pair,line)=>pair.some(t=>t.includes(query)) ? [line] : []) : [];
      count.textContent=query ? hits.length ? '找到 '+hits.length+' 句' : '没有找到匹配的原句' : '';
      results.innerHTML=hits.map(i=>{
        const s=lesson.sentences[i];
        return '<button type="button" data-search-line="'+i+'"><time>'+formatTime(s.start)+'</time><span lang="en">'+escapeHtml(s.en)+'</span>'+(s.zh?'<small>'+escapeHtml(s.zh)+'</small>':'')+'</button>';
      }).join('');
      results.scrollTop=0;
    }
    input.addEventListener('input',render);
    input.addEventListener('keydown',e=>{
      if(e.isComposing||!results.firstElementChild||!['Enter','ArrowDown'].includes(e.key))return;
      e.preventDefault();results.firstElementChild.focus();
    });
    results.addEventListener('keydown',e=>{
      if(!['ArrowDown','ArrowUp'].includes(e.key))return;
      e.preventDefault();
      (e.key==='ArrowUp'?e.target.previousElementSibling||input:e.target.nextElementSibling)?.focus();
    });
    results.addEventListener('click',e=>{
      const hit=e.target.closest('button[data-search-line]');
      if(!hit)return;
      const line=Number(hit.dataset.searchLine);
      closeModal();if(getLesson()!==lesson)return;
      locate(line);
      list.querySelector('.sentence[data-line="'+line+'"]')?.focus({preventScroll:true});
    });
    input.focus();
  }
  // 手机长按圈选后，按钮按下时保留阅读区选择，避免操作系统在 click 前清空选区。
  contextButton.addEventListener('pointerdown',e=>{if(selection)e.preventDefault();});
  studio.addEventListener('click',e=>{
    const control=e.target.closest('[data-reading]');
    if(!control || !getLesson())return;
    const prefs=getPrefs();
    switch(control.dataset.reading){
      case 'search':searchArticle();return;
      case 'lookup-pause':prefs.lookupPause=prefs.lookupPause===false;persist();break;
      case 'text-only':
        revealQuestions=false;
        prefs.transcriptOnly=!studio.classList.contains('transcript-only');persist();hideMenu();break;
      case 'lookup':lookup=!lookup;hideMenu();break;
      case 'context':
        if(selection){if(selection.lesson===getLesson())lookupTerm(selection.text,selection.line);else clearSelection();return;}
        lookup=false;break;
    }
    showControls();
  });
  showControls();
  // 主动进入订正时必须能看到选项。这个临时覆盖不能改掉学生在自由精听中的排版偏好。
  return {showQuestions(active) {revealQuestions=active;showControls();}};
}
