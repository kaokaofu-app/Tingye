import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {formatTime} from './player.js';
import {captionLimit,decodeCaptions,parseCaptions,fitCaptions,cueAt,termPattern,localDictation} from './local-captions.mjs';

const mediaTypes=['mp3','wav','m4a','aac','flac','ogg','oga','opus','weba','webm'];
const types={audio:mediaTypes,subtitle:['srt','vtt']};
const kindOf=file=>Object.keys(types).find(k=>types[k].includes(file?.name.toLowerCase().split('.').at(-1)));
const clock=t=>t<3600?formatTime(t):Math.floor(t/3600)+':'+formatTime(t%3600);
const btn=(id,label,glyph='',extra='')=>`<button type="button" data-ll="${id}" ${extra}>${glyph?icon(glyph,18):''}${label}</button>`;
const square=(id,label,glyph)=>btn(id,'',glyph,`class="ll-square" title="${label}" aria-label="${label}"`);
const loadStyle=()=>{
  if(document.querySelector('[data-local-sheet]'))return;
  const link=document.createElement('link');
  link.rel='stylesheet';link.dataset.localSheet='';
  link.href=typeof __TY_ASSETS__==='undefined'?'/local-listening.css':__TY_ASSETS__['local-listening.css'];
  link.onerror=()=>link.remove();document.head.append(link);
};
function picker(kind,title,tip,glyph){
  const accept=(kind==='audio'?'audio/*,':'text/vtt,application/x-subrip,')+types[kind].map(x=>'.'+x).join(',');
  return `<input type="file" data-pick="${kind}" accept="${accept}" aria-label="${title}" hidden>
    <button class="ll-file" type="button" data-ll="${kind}">
    <span>${icon(glyph,22)}</span><strong>${title}</strong>
    <small data-file="${kind}" data-default="${tip}">${tip}</small></button>`;
}

// 只用浏览器原生媒体解码，不读整段音频进内存。每次尝试独享一个 URL，取消或失败都归还。
export async function openMedia(file,signal){
  const head=new TextDecoder().decode(await file.slice(0,2048).arrayBuffer()).trimStart();
  if(/^(?:#EXTM3U|\[playlist\]|<\?xml|<asx\b|<mpd\b|<html\b)/i.test(head))
    throw Error('请选音频文件，播放列表与网页不能用于本地精听。');
  if(signal.aborted)throw new DOMException('已取消','AbortError');
  const audio=new Audio(),url=URL.createObjectURL(file);
  audio.preload='metadata';audio.muted=true;
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>fail('音频读取超时，请确认文件可用后再试。'),20000);
    const done=()=>{clearTimeout(timer);audio.removeEventListener('loadedmetadata',ready);audio.removeEventListener('error',bad);};
    const fail=message=>{done();reject(Error(message));};
    const bad=()=>fail('浏览器无法解码这段音频，请改用 MP3、M4A 或 WAV。');
    const ready=()=>{if(!Number.isFinite(audio.duration)||audio.duration<=0)bad();else{done();resolve();}};
    signal.addEventListener('abort',()=>{
      done();audio.pause();audio.removeAttribute('src');audio.load();URL.revokeObjectURL(url);
      reject(new DOMException('已取消','AbortError'));
    },{once:true});
    audio.addEventListener('loadedmetadata',ready);
    audio.addEventListener('error',bad);audio.src=url;
  });
  return audio;
}

export function mountLocalListening({root,signal,volume,lookup,back,toast}){
  if(signal.aborted)return;
  loadStyle();
  const page=document.createElement('section');
  page.className='local-listening';page.setAttribute('aria-label','本地精听');
  page.innerHTML=`<header class="ll-head">${btn('back','听力专项','left')}<h1>本地精听</h1>
    ${btn('reset','换文件','change','hidden')}</header>
    <div class="ll-picker">
      <h2>选择音频和配套字幕</h2>
      <p>文件只在当前页使用，不上传、不计分。离开后不会保留文件和听写。</p>
      <div class="ll-files">
        ${picker('audio','选择音频','MP3、M4A、WAV 等','wave')}
        ${picker('subtitle','选择字幕','SRT 或 WebVTT · 最多 2 MB','text')}
      </div>
      <div class="ll-setup">${btn('open','打开精听','studio','class="ll-primary" disabled')}
        ${btn('cancel','取消读取','','hidden')}
        <span>也可以把这两个文件一起拖到这里</span></div>
    </div>
    <div class="ll-confirm" hidden><span>换文件将清空本次听写。</span>${btn('keep','继续练习')}${btn('discard','确认更换')}</div>
    <p class="ll-message" role="status" aria-live="polite"></p><div class="ll-desk"></div>`;
  root.replaceChildren(page);
  const $=s=>page.querySelector(s),control=id=>$(`[data-ll="${id}"]`);
  const pickerBox=$('.ll-picker'),desk=$('.ll-desk'),message=$('.ll-message'),confirm=$('.ll-confirm');
  let files={},task,session;
  function info(text='',error=false){
    message.textContent=text;message.classList.toggle('ll-warning',error);
  }
  function update(){
    const waiting=!!task&&!session;
    for(const [kind,title] of [['audio','改选音频'],['subtitle','改选字幕']]){
      const file=files[kind],label=$(`[data-file="${kind}"]`);
      control(kind).disabled=waiting;
      control(kind).querySelector('strong').textContent=file?title:title.replace('改选','选择');
      label.textContent=file?.name??label.dataset.default;
      label.title=file?.name||'';
      control(kind).classList.toggle('ll-chosen',!!file);
    }
    control('open').disabled=waiting||!files.audio||!files.subtitle;
    control('cancel').hidden=!waiting;
    control('reset').hidden=!session;
    pickerBox.hidden=!!session;
  }
  function release(){
    task?.abort();task=null;session=null;
    desk.replaceChildren();confirm.hidden=true;
  }
  function reset(focus=true){
    release();files={};info();update();
    if(focus)control('audio').focus();
  }
  function pick(items,kind){
    if(task||!items.length)return;
    const pending={};
    for(const file of items){
      const type=kindOf(file);
      if(!type||(kind&&kind!==type)){info('请选择一个音频文件和一个 .srt 或 .vtt 字幕文件。',true);return;}
      if(pending[type]){info('一次请选择一段音频和一份字幕。',true);return;}
      if(file.size===0){info('文件为空，请重新选择。',true);return;}
      if(type==='subtitle'&&file.size>captionLimit){info('字幕超过 2 MB，请先按内容分段。',true);return;}
      pending[type]=file;
    }
    Object.assign(files,pending);info();update();
  }
  async function open(){
    if(!files.audio||!files.subtitle||task)return;
    const current=task=new AbortController(),child=current.signal;
    info('正在读取本机文件…');update();
    try{
      const {text,encoding}=decodeCaptions(await files.subtitle.arrayBuffer());
      const parsed=await parseCaptions(text,files.subtitle.name,child);
      if(child.aborted)return;
      const media=await openMedia(files.audio,child);
      if(child.aborted)return;
      const fitted=fitCaptions(parsed,media.duration);
      const notices=[];
      if(encoding!=='utf-8')notices.push('字幕按 '+encoding.toUpperCase()+' 读取');
      if(parsed.invalid)notices.push(parsed.invalid+' 段格式异常，已跳过');
      if(fitted.skipped)notices.push(fitted.skipped+' 句过短或超出音频，已跳过');
      if(fitted.trimmed)notices.push(fitted.trimmed+' 句按音频结尾截短');
      if(fitted.overlap)notices.push('字幕有重叠，连播时优先显示较晚开始的一句');
      info(notices.join('。'));
      session=practice({desk,media,rows:fitted.rows,volume,lookup,signal:child,toast,info,files});
      files={};update();
      control('play')?.focus({preventScroll:true});
    }catch(error){
      if(child.aborted)return;
      release();update();info(error.name==='Error'?error.message:'文件未能读取，请重新选择后再试。',true);
    }
  }
  page.addEventListener('click',event=>{
    const action=event.target.closest('[data-ll]')?.dataset.ll;
    if(action==='back')back();
    if(action==='audio'||action==='subtitle')$(`[data-pick="${action}"]`).click();
    if(action==='open')open();
    if(action==='cancel'){release();update();info('已取消读取。');}
    if(action==='reset'){
      if(!session?.hasWork())reset();
      else{session.pause();confirm.hidden=false;control('keep').focus();}
    }
    if(action==='discard')reset();
    if(action==='keep'){confirm.hidden=true;control('reset').focus();}
  },{signal});
  for(const input of page.querySelectorAll('[data-pick]')){
    input.addEventListener('change',()=>{
      pick([...input.files],input.dataset.pick);input.value='';
    },{signal});
  }
  page.addEventListener('dragover',event=>{
    if(!event.dataTransfer?.types.includes('Files'))return;
    event.preventDefault();event.dataTransfer.dropEffect=task?'none':'copy';
    if(!task)pickerBox.classList.add('ll-drop');
  },{signal});
  page.addEventListener('dragleave',event=>{
    if(!page.contains(event.relatedTarget))pickerBox.classList.remove('ll-drop');
  },{signal});
  page.addEventListener('drop',event=>{
    event.preventDefault();pickerBox.classList.remove('ll-drop');
    pick([...event.dataTransfer.files]);
  },{signal});
  window.addEventListener('pagehide',()=>reset(false),{signal});
  signal.addEventListener('abort',()=>{release();files={};page.remove();},{once:true});
}

function practice({desk,media,rows,volume,lookup,signal,toast,info,files}){
  const count=rows.length,bilingual=rows.some(row=>row.en&&row.zh);
  desk.innerHTML=`<div class="ll-source"><strong>${esc(files.audio.name)}</strong>
    <span>${esc(files.subtitle.name)} · ${count} 句 · 仅本页</span></div>
    <div class="ll-player">
      <div class="ll-timeline"><time data-time>00:00</time><input type="range" data-seek aria-label="播放位置" min="0" max="${media.duration}" step="0.01" value="0"><time>${clock(media.duration)}</time></div>
      <div class="ll-controls"><div class="ll-transport">
        ${square('prev','上一句','previous')}${square('play','播放','play')}${square('next','下一句','next')}
      </div>
      <select data-mode aria-label="播放方式"><option value="free">连播</option><option value="once">单句</option><option value="repeat">单句循环</option></select>
      <select data-rate aria-label="播放速度">${[.5,.75,1,1.25,1.5,2].map(n=>`<option value="${n}" ${n===1?'selected':''}>${n}×</option>`).join('')}</select>
      ${square('mute','静音','volume')}</div>
    </div>
    <div class="ll-toolbar">
      <div role="group" aria-label="学习方式">${btn('read','原文','','aria-pressed="true"')}${btn('write','听写','','aria-pressed="false"')}</div>
      ${btn('language','双语','','aria-pressed="true"')}${btn('words','本句查词','','aria-expanded="false"')}
      ${btn('follow','跟随','locate','aria-pressed="true"')}
    </div>
    <div class="ll-words" hidden></div>
    <div class="ll-caption-view">
      <div class="ll-reader" tabindex="0" aria-label="本地字幕"></div>
      <div class="ll-pager">${btn('earlier','前一页')}<span></span>${btn('later','后一页')}</div>
    </div>
    <section class="ll-dictation" hidden>
      <label><span data-instruction></span><textarea data-write rows="3" lang="en" maxlength="5000" spellcheck="false" autocapitalize="off" autocomplete="off"></textarea></label>
      <div>${btn('check','核对','','class="ll-primary"')}${btn('again','重听本句','repeat')}${btn('show','看原句')}</div>
      <p class="ll-result" role="status"></p><div class="ll-reference" hidden></div>
    </section>
    <p class="ll-keys">空格播放或暂停，方向键切句。字幕按句同步，听写只留在当前页。</p>`;
  media.hidden=true;media.dataset.localAudio='';desk.append(media);
  const $=selector=>desk.querySelector(selector),control=id=>$(`[data-ll="${id}"]`);
  const mode=$('[data-mode]'),speed=$('[data-rate]'),seek=$('[data-seek]'),time=$('[data-time]');
  const reader=$('.ll-reader'),pager=$('.ll-pager'),terms=$('.ll-words'),input=$('[data-write]');
  const message=$('.ll-result'),reference=$('.ll-reference');
  const pageSize=48,drafts=new Map();
  let chosen=0,active=-1,page=-1,follow=true,dual=bilingual,writing=false,previousMode='free';
  let timer,ended=false,wanted=false,attempt=0;
  const hasEnglish=row=>/[a-z]/i.test(row.en);
  const row=()=>rows[chosen];
  const text=item=>(item.en?`<span lang="en">${esc(item.en)}</span>`:'')+
    (item.zh?`<span lang="zh" ${item.en&&!dual?'hidden':''}>${esc(item.zh)}</span>`:'');
  function pressed(id,value){control(id).setAttribute('aria-pressed',String(value));}
  function setIcon(id,name,title){
    const b=control(id);
    if(b.title===title)return;
    b.innerHTML=icon(name,19);b.title=title;b.setAttribute('aria-label',title);
  }
  function closeTerms(){terms.hidden=true;terms.replaceChildren();control('words').setAttribute('aria-expanded','false');}
  function updateLine(force=false){
    const target=Math.floor(chosen/pageSize);
    if(page<0||follow&&target!==page||force)renderPage(follow?target:Math.max(0,page));
    for(const b of reader.querySelectorAll('[aria-current],.ll-selected')){
      b.removeAttribute('aria-current');b.classList.remove('ll-selected');
    }
    const selected=reader.querySelector(`[data-cue="${chosen}"]`);
    if(!selected)return;
    if(active===chosen)selected.setAttribute('aria-current','true');
    else if(media.paused)selected.classList.add('ll-selected');
    if(follow&&!writing){
      const top=selected.offsetTop,bottom=top+selected.offsetHeight;
      if(top<reader.scrollTop||bottom>reader.scrollTop+reader.clientHeight)
        reader.scrollTop=Math.max(0,top-reader.clientHeight*.28);
    }
  }
  function renderPage(n){
    page=n;
    const from=n*pageSize,to=Math.min(count,from+pageSize);
    reader.innerHTML=rows.slice(from,to).map((item,i)=>`<button type="button" data-cue="${from+i}">
      <time>${clock(item.start)}</time><span class="ll-line">${text(item)}</span></button>`).join('');
    reader.scrollTop=0;
    control('earlier').disabled=from===0;control('later').disabled=to===count;
    pager.querySelector('span').textContent=`${from+1}–${to} / ${count} 句`;
    pager.hidden=count<=pageSize;
  }
  function setFollow(value){
    follow=value;pressed('follow',value);
    control('follow').innerHTML=icon('locate',16)+(value?'跟随':'回到当前句');
    if(value)updateLine();
  }
  function showReference(show){
    reference.hidden=!show;reference.innerHTML=show?text(row()):'';
    control('show').textContent=show?'收起原句':'看原句';
  }
  function refreshWriting(){
    const english=hasEnglish(row());
    input.value=drafts.get(chosen)??'';
    input.disabled=control('check').disabled=!english;
    $('[data-instruction]').textContent=`第 ${chosen+1} / ${count} 句 · ${english?'写下听到的英文':'本句没有英文，请切到下一句'}`;
    message.textContent='';showReference(false);
  }
  function choose(index,highlight){
    const changed=index!==chosen;
    chosen=index;active=highlight;
    if(changed)closeTerms();
    control('prev').disabled=chosen===0;control('next').disabled=chosen===count-1;
    control('words').disabled=!hasEnglish(row());
    if(writing&&changed)refreshWriting();
    if(!writing)updateLine();
  }
  // 连播遵循真实时间，包括前奏和字幕空隙。单句、循环固定在手选的时间窗口，
  // 即使下一条字幕与之重叠，也不把正在听写的句子偷偷换掉。
  function tick(){
    clearTimeout(timer);
    if(signal.aborted)return;
    const at=media.currentTime,free=mode.value==='free';
    time.textContent=clock(at);seek.value=String(at);seek.setAttribute('aria-valuetext',clock(at));
    let next=Infinity;
    if(free){
      const atCue=cueAt(rows,at);
      if(chosen!==atCue.near||active!==atCue.current)choose(atCue.near,atCue.current);
      next=atCue.change;
    }else{
      const live=at>=row().start&&at<row().end?chosen:-1;
      if(live!==active)choose(chosen,live);
      next=row().end;
    }
    if(media.seeking||media.paused||!wanted)return;
    if(!free&&at>=next-.01){finish();return;}
    if(Number.isFinite(next))timer=setTimeout(tick,Math.max(12,Math.min(1000,(next-at)*1000/media.playbackRate)));
  }
  function pause(){
    attempt++;wanted=false;clearTimeout(timer);
    media.pause();setIcon('play','play','播放');
  }
  function play(){
    const id=++attempt;wanted=true;
    setIcon('play','pause','暂停');
    media.play().catch(error=>{
      if(signal.aborted||attempt!==id)return;
      pause();
      if(error.name!=='AbortError')info('音频未能播放，请重新点播放或换一种音频格式。',true);
    });
  }
  function finish(){
    if(mode.value==='repeat'&&wanted){
      media.currentTime=row().start;if(media.paused)play();
    }else{
      pause();ended=true;
      if(mode.value!=='free')media.currentTime=row().end;
    }
  }
  function jump(index,autoplay=true){
    if(!Number.isInteger(index)||!rows[index])return;
    if(!autoplay)pause();
    ended=false;choose(index,index);setFollow(true);media.currentTime=row().start;
    if(autoplay)play();
  }
  function toggle(){
    if(wanted){pause();return;}
    if(mode.value!=='free'&&(ended||media.currentTime<row().start||media.currentTime>=row().end-.01)){
      jump(chosen);return;
    }
    if(mode.value==='free'&&(ended||media.ended||media.currentTime>=media.duration-.01))media.currentTime=0;
    ended=false;closeTerms();play();
  }
  function writingMode(on){
    if(on===writing)return;
    pause();closeTerms();writing=on;
    if(on){previousMode=mode.value;mode.value='once';}
    else mode.value=previousMode;
    mode.querySelector('[value=free]').disabled=on;
    pressed('read',!on);pressed('write',on);
    $('.ll-caption-view').hidden=control('words').hidden=control('follow').hidden=on;
    $('.ll-dictation').hidden=!on;
    jump(chosen,false);
    if(on)refreshWriting();
    else{showReference(false);updateLine();}
  }
  function check(){
    if(!writing||input.disabled)return;
    message.classList.remove('ll-correct');
    try{
      const changes=localDictation(row().en,input.value);
      if(!changes){message.textContent='先写下听到的英文。';input.focus();return;}
      showReference(true);
      if(!changes.length){message.classList.add('ll-correct');message.textContent='整句拼写正确。';return;}
      message.textContent=changes.map(c=>c.kind==='extra'?'多写 '+c.typed:c.kind==='missing'?'漏写 '+c.expected:
        c.typed+' → '+c.expected).join('；');
    }catch(error){message.textContent=error.message;}
  }
  function words(){
    if(!terms.hidden){closeTerms();return;}
    pause();terms.hidden=false;control('words').setAttribute('aria-expanded','true');
    const list=[...row().en.matchAll(termPattern)].map(m=>m[0]).filter(word=>/^[a-z]/i.test(word)&&word.length<=60);
    terms.innerHTML='<span>选择单词查义</span>'+[...new Set(list)].map(t=>
      `<button type="button" lang="en" data-term="${esc(t)}">${esc(t)}</button>`).join('');
    if(!list.length)terms.textContent='本句没有可查询的英文单词。';
  }
  const actions={
    play:toggle,prev:()=>jump(chosen-1),next:()=>jump(chosen+1),again:()=>jump(chosen),
    mute:()=>volume.toggle(),read:()=>writingMode(false),write:()=>writingMode(true),words,check,
    show:()=>showReference(reference.hidden),follow:()=>setFollow(!follow),
    language:()=>{dual=!dual;pressed('language',dual);if(!writing)updateLine(true);else if(!reference.hidden)showReference(true);},
    earlier:()=>{setFollow(false);renderPage(page-1);updateLine();},
    later:()=>{setFollow(false);renderPage(page+1);updateLine();}
  };
  desk.addEventListener('click',e=>{
    const b=e.target.closest('button');
    if(!b||b.disabled)return;
    if(b.hasAttribute('data-cue'))jump(Number(b.dataset.cue));
    else if(b.dataset.term){pause();lookup(b.dataset.term);}
    else if(Object.hasOwn(actions,b.dataset.ll))actions[b.dataset.ll]();
  },{signal});
  seek.addEventListener('input',()=>{
    const at=Number(seek.value);
    ended=false;
    if(mode.value==='free')media.currentTime=at;
    else{
      const i=cueAt(rows,at).near;
      choose(i,i);media.currentTime=at>=row().start&&at<row().end-.01?at:row().start;
    }
    tick();
  },{signal});
  speed.addEventListener('change',()=>{media.playbackRate=Number(speed.value);tick();},{signal});
  mode.addEventListener('change',()=>{
    const at=media.currentTime;
    if(mode.value!=='free'&&(ended||at<row().start||at>=row().end))media.currentTime=row().start;
    ended=false;tick();
  },{signal});
  input.addEventListener('input',()=>{
    if(input.value)drafts.set(chosen,input.value);else drafts.delete(chosen);
    message.textContent='';showReference(false);
  },{signal});
  input.addEventListener('keydown',e=>{
    if(!e.isComposing&&e.key==='Enter'&&(e.ctrlKey||e.metaKey)){e.preventDefault();check();}
  },{signal});
  for(const event of ['wheel','touchmove'])reader.addEventListener(event,()=>{
    if(follow&&reader.scrollHeight>reader.clientHeight)setFollow(false);
  },{signal,passive:true});
  document.addEventListener('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.altKey||event.metaKey||event.ctrlKey||
      document.querySelector('dialog[open]')||document.body.hasAttribute('data-study-open'))return;
    if(event.key==='Escape'&&!terms.hidden){closeTerms();control('words').focus();return;}
    if(event.target.closest('input,textarea,select,a,summary,[contenteditable=true]'))return;
    // 空格保留按钮的默认激活语义；点过播放键之后仍能用方向键换句。
    if(event.target.closest('button')&&(event.key===' '||!desk.contains(event.target)))return;
    const action=new Map([[' ',toggle],['ArrowLeft',actions.prev],['ArrowRight',actions.next]]).get(event.key);
    if(action){event.preventDefault();if(!event.repeat)action();}
  },{signal});
  const unbind=volume.bind(media,false,{pause});
  const off=volume.subscribe(level=>setIcon('mute',level.muted?'muted':'volume',level.muted?'取消静音':'静音'));
  for(const event of ['timeupdate','seeked','ratechange','playing'])media.addEventListener(event,tick,{signal});
  media.addEventListener('ended',()=>{if(media.ended&&wanted)finish();},{signal});
  media.addEventListener('pause',()=>{if(media.paused&&!media.ended&&wanted)pause();},{signal});
  media.addEventListener('error',()=>{pause();info('这段音频无法继续解码，请换一种格式。',true);},{signal});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause();},{signal});
  document.addEventListener('tingye-room-visibility',()=>{
    if(document.body.hasAttribute('data-study-open'))pause();
  },{signal});
  signal.addEventListener('abort',()=>{pause();unbind();off();drafts.clear();},{once:true});
  control('language').hidden=!bilingual;
  control('write').disabled=!rows.some(hasEnglish);
  choose(0,-1);tick();
  return {pause,hasWork:()=>drafts.size>0};
}
