import {escapeHtml as esc} from './html.js';
import {formatTime} from './player.js';
import {icon} from './icons.js';
import {getLexicon} from './lexicon.mjs';
import {excerptPlayer} from './word-excerpt.js';
import {indexExamples} from './example-index.mjs';

let library;
function corpus(){
  if(!library){
    const data=fetch('/api/library?view=corpus',{signal:AbortSignal.timeout(14000)}).then(async response=>{
      if(!response.ok)throw Error('例句没有载入');
      const rows=await response.json();
      if(!Array.isArray(rows)||!rows.every(track=>Array.isArray(track?.rows)&&/^\/(?:private-)?content\//.test(track.src)))throw Error('音频索引已过期');
      return rows;
    });
    // 原文库和词典相互独立。只有词典请求失败时，仍可按实际拼写搜原声。
    library=Promise.all([data,getLexicon().catch(()=>null)]).then(async ([tracks,dictionary])=>{
      const full=await indexExamples(tracks,dictionary?.forms);
      return {...full,forms:Boolean(dictionary)};
    }).catch(error=>{library=undefined;throw error;});
  }
  return library;
}
function example(row,index,onOpen){
  const {item,en,left,right,exact,start}=row;
  return '<article class="original-example"><p lang="en">'+esc(en.slice(0,left))+'<mark>'+esc(en.slice(left,right))+'</mark>'+esc(en.slice(right))+'</p>'+
    '<small>'+esc(item.title)+(exact?'':' · 相关词形')+'</small><div>'+
    '<button type="button" class="quiet" data-preview="'+index+'" aria-pressed="false" aria-label="回听第 '+(index+1)+' 句 '+formatTime(start)+'">'+icon('play',17)+'回听 '+formatTime(start)+'</button>'+
    (onOpen?'<button type="button" class="quiet" data-jump-example="'+index+'">看上下文 '+icon('right',14)+'</button>':'')+
    '</div><small role="status"></small></article>';
}
const suggestion=value=>'<button type="button" class="chip" lang="en" data-suggestion="'+esc(value)+'">'+esc(value)+'</button>';
export function bindExamples(host,{audio,player,initial='',input,omit,enabled,onOpen}){
  const card=Boolean(input),size=card?3:6;
  const content=card?'':'<label class="learn-search">'+icon('search',18)+'<input type="search" lang="en" autocomplete="off" maxlength="120" placeholder="输入英文单词或短语" aria-label="在原声中搜单词或短语"></label>';
  host.innerHTML=content+'<p class="examples-note" role="status">正在整理原句…</p><div class="examples-results"></div>';
  const field=input||host.querySelector('input'),hint=host.querySelector('.examples-note'),list=host.querySelector('.examples-results');
  const alive=()=>enabled()&&host.isConnected;
  const clips=excerptPlayer({audio,player,enabled:alive});
  const events=new AbortController();
  let index,rows=[],limit=0,timer;
  function add(){
    const end=Math.min(limit+size,rows.length);
    const more=end<rows.length&&!card?'<button type="button" class="quiet examples-more" data-next-examples>再看 '+Math.min(size,rows.length-end)+' 句 '+icon('down',16)+'</button>':'';
    list.querySelector('[data-next-examples]')?.remove();
    list.insertAdjacentHTML('beforeend',rows.slice(limit,end).map((row,i)=>example(row,i+limit,onOpen)).join('')+more);
    limit=end;
  }
  function search(){
    if(!index||!alive())return;
    clips.stop();list.replaceChildren();
    const term=field.value.trim();
    if(!term){
      hint.textContent=card?'请输入英文单词或短语。':'从 '+index.length.toLocaleString('zh-CN')+' 句原声中找用法。搜索在本机完成。';
      if(!card){
        const samples=['work','make sure','environment','bank','study','instead of'].filter(w=>index.query(w).matches.length>0).slice(0,4);
        if(samples.length)list.innerHTML='<div class="word-actions">'+samples.map(suggestion).join('')+'</div>';
      }
      return;
    }
    const {matches,alternatives}=index.query(term,omit);
    rows=matches;limit=0;
    const note=index.forms?'':' · 词形表未载入，当前按原词查找';
    if(!rows.length){
      hint.textContent=(card?'暂时没有其他原句。':alternatives.length?'没有完全匹配的原句。试试这些拼法。':'没找到这个说法，试试更短的英文短语。')+note;
      if(!card&&alternatives.length)list.innerHTML='<div class="word-actions">'+alternatives.map(suggestion).join('')+'</div>';
      return;
    }
    hint.textContent=(card&&rows.length>size?'选取 '+size+' 句':'找到 '+rows.length+' 句')+(audio.muted?' · 当前静音':'')+note;
    add();
  }
  function load(){
    if(!alive())return;
    hint.textContent='正在整理原句…';list.replaceChildren();
    corpus().then(data=>{index=data;search();}).catch(()=>{
      if(!alive())return;
      hint.textContent='原句暂时没有载入。请检查网络。';
      list.innerHTML='<button type="button" class="quiet" data-retry-examples>重新载入</button>';
    });
  }
  function change(){
    clips.stop();clearTimeout(timer);
    timer=setTimeout(search,180);
  }
  if(!card){field.value=initial;field.focus({preventScroll:true});}
  field.addEventListener('input',change,{signal:events.signal});
  host.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button||!alive())return;
    if(button.hasAttribute('data-next-examples')){
      const next=limit;add();list.querySelector('[data-preview="'+next+'"]')?.focus();return;
    }
    if(button.hasAttribute('data-retry-examples')){load();return;}
    if(button.hasAttribute('data-suggestion')){
      field.value=button.dataset.suggestion;
      field.focus({preventScroll:true});search();return;
    }
    const row=rows[Number(button.dataset.preview??button.dataset.jumpExample)];
    if(!row)return;
    if(button.hasAttribute('data-preview')){
      const status=button.closest('article').querySelector('[role=status]');
      clips.play({btn:button,notice:status,source:row.item.src,from:row.start,to:row.end});
    }else if(button.hasAttribute('data-jump-example')){
      clips.stop();onOpen?.(row);
    }
  },{signal:events.signal});
  load();
  return ()=>{clips.close();events.abort();clearTimeout(timer);};
}
