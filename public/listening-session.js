import {formatTime} from './player.js';

const defaults = {repeat:'3', interval:'5', auto:true, split:false, english:true, chinese:true, shadow:false};
const speeds = ['0.6','0.75','0.9','1','1.25','1.5','2'];
const intervals = ['0','2','5','10','15','30','0.5x','1x','1.5x'];
const repeats = [...Array.from({length:10},(_,i)=>String(i+1)), 'infinite'];
const wordPattern = /[A-Za-zÀ-ÖØ-öø-ÿ0-9]+(?:[’'‐‑-][A-Za-zÀ-ÖØ-öø-ÿ0-9]+)*|[\u3400-\u9fff]/gu;
function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function write(key,value) {
  try { localStorage.setItem(key,JSON.stringify(value)); return true; } catch { /* 禁用存储时仍可练习。 */ return false; }
}
function options(values, label) {
  return values.map(value=>`<option value="${value}">${label(value)}</option>`).join('');
}
function preciseTime(seconds) {
  const centiseconds=Math.max(0,Math.round(seconds*100));
  return formatTime(centiseconds/100)+'.'+String(centiseconds%100).padStart(2,'0');
}
function validPreference(input) {
  const value={...defaults};
  for(const name of ['auto','split','english','chinese','shadow']) if(typeof input?.[name]==='boolean')value[name]=input[name];
  if(repeats.includes(input?.repeat))value.repeat=input.repeat;
  if(intervals.includes(input?.interval))value.interval=input.interval;
  return value;
}

// 只有逐词对齐完整时才拆句。使用原录音时间边界，避免按字符数量猜测断点。
export function listeningUnits(lesson, split) {
  const result=[];
  lesson.sentences.forEach((s,line)=>{
    const matches=[...s.en.matchAll(wordPattern)];
    const times=lesson.wordTimings?.[s.id];
    const aligned=Array.isArray(times)&&matches.length>0&&times.length===2*matches.length&&
      times.every((v,i)=>Number.isFinite(v)&&v>=0&&v<=(s.end-s.start)*100+1&&
        (i%2?v>times[i-1]:i===0||v>=times[i-1]));
    const tokens=aligned?matches.map((m,i)=>({text:m[0],offset:m.index,
      start:s.start+times[2*i]/100,end:s.start+times[2*i+1]/100})):[];
    let first=0;
    const emit=(next)=>{
      const start=first?tokens[first].start:s.start;
      const end=next<tokens.length?tokens[next].start:s.end;
      const offset=first?tokens[first].offset:0, limit=next<tokens.length?tokens[next].offset:s.en.length;
      result.push({line,start,end,offset,text:s.en.slice(offset,limit),translation:s.zh||'',tokens:tokens.slice(first,next)});
      first=next;
    };
    if(split && tokens.length>=18){
      for(let i=1;i<tokens.length;i++){
        const count=i-first,remaining=tokens.length-i;
        if(count<6||remaining<5||tokens[i].start>=s.end||tokens[i].start<=s.start)continue;
        const punctuation=s.en.slice(tokens[i-1].offset+tokens[i-1].text.length,tokens[i].offset);
        if(/[,:;.!?—–]/.test(punctuation)||count>=16)emit(i);
      }
    }
    emit(tokens.length);
  });
  return result;
}

// 留出与这一遍示范等长的时间供开口练习。只停播放器，不请求录音权限，也不上传任何声音。
export function speakingGap(unit, rate) {
  return (unit.end-unit.start)/(Number.isFinite(rate)&&rate>0?rate:1);
}

export function installListeningSession({player,host,onRateChange,getLines}) {
  const audio=player.audio, settingsKey='tingye.intensive.v1';
  const prefs=validPreference(read(settingsKey,{}));
  let units=[],scope=null,current=0,pass=1,finished=false,marks=null,history=[],loaded=null,previousLoop=false;
  let wordNodes=[],highlight=-1,frame=0,returnFocus=null,pendingResume=null,allUnits=[];
  let comparison=null,compareVersion=0;
  let gapLeft=0,deadline=0,countdown=0;
  const here=()=>units[current];
  const active=()=>player.training===controller;
  const playing=()=>!audio.paused||Boolean(player.gapTimer);
  const fields=new Map();
  const by=name=>fields.get(name);
  const historyKey=()=>settingsKey+'.ab.'+loaded.id;
  host.classList.add('listening-session');
  host.hidden=true;
  host.innerHTML=`<section aria-label="单句精听">
    <header><h2 tabindex="-1" data-ls="heading">单句精听</h2><span data-ls="position"></span><button type="button" data-do="exit">退出精听</button></header>
    <div class="ls-reading"><p lang="en" data-ls="original"></p><p data-ls="translation"></p></div>
    <div class="ls-seek"><span data-ls="time"></span><input data-ls="progress" type="range" min="0" step="0.01" aria-label="原声播放位置"></div>
    <div class="ls-play"><button type="button" data-do="prev">上一句</button><button type="button" data-do="back">回退 2 秒</button><button class="ls-primary" type="button" data-do="toggle">播放</button><button type="button" data-do="next">下一句</button></div>
    <div class="ls-state"><span class="ls-status" data-ls="status" role="status"></span>
      <span data-ls="countdown" aria-hidden="true"></span><button type="button" data-do="skip" hidden>跳过留白</button></div>
    <div class="ls-speaking">
      <label class="ls-shadow"><input type="checkbox" data-ls="shadow"><span><strong>跟读留白</strong><small>每遍原声后留出同样长的时间跟读，不录音。</small></span></label>
      <button type="button" data-do="compare" aria-haspopup="dialog">跟读对比</button>
    </div>
    <p data-ls="notice" role="status" hidden></p>
    <div class="ls-options"><details><summary>精听设置</summary><div class="ls-grid">
      <label>播放速度<select data-ls="speed">${options(speeds,v=>v+'×')}</select></label>
      <label>每句播放<select data-ls="repeat">${options(repeats,v=>v==='infinite'?'无限次':v+' 次')}</select></label>
      <label data-ls="interval-label">播放间隔<select data-ls="interval">${options(intervals,v=>v.endsWith('x')?'句长的 '+v.slice(0,-1)+' 倍':v+' 秒')}</select></label>
      <label><input type="checkbox" data-ls="auto">自动下一句</label><label><input type="checkbox" data-ls="split">拆分有逐词时间的长句</label>
      <label><input type="checkbox" data-ls="english">显示原文</label><label><input type="checkbox" data-ls="chinese">显示整句译文</label>
    </div></details>
    <details><summary>A–B 区间复听</summary><p data-ls="marks"></p><div class="ls-ab">
      <button type="button" data-do="mark">设 A 点</button><button type="button" data-do="reset">重新标记</button><button type="button" data-do="exit-range">退出区间</button>
    </div><label>历史区间<select data-ls="history" aria-label="选择历史区间"></select></label></details></div>
  </section>`;
  for(const field of host.querySelectorAll('[data-ls]'))fields.set(field.dataset.ls,field);
  const buttons=new Map([...host.querySelectorAll('[data-do]')].map(button=>[button.dataset.do,button]));
  const btn=action=>buttons.get(action);
  function remember(key,value) {
    if(!write(key,value)){
      by('notice').hidden=false;
      by('notice').textContent='浏览器存储不可用，本次设置或区间只能临时使用。';
    }
  }
  function trainingUnits(){
    allUnits=listeningUnits(loaded,prefs.split);
    return scope?allUnits.filter(u=>scope.has(u.line)):allUnits;
  }
  function unitAt(time) {
    let lo=0,hi=units.length;
    while(lo<hi){const mid=(lo+hi)>>>1;if(units[mid].start<=time)lo=mid+1;else hi=mid;}
    return Math.max(0,lo-1);
  }
  function original(){
    const unit=here(), target=by('original');
    wordNodes=[];highlight=-1;target.replaceChildren();
    let offset=0;
    for(const token of unit.tokens){
      const start=token.offset-unit.offset,span=document.createElement('span');
      span.textContent=token.text;
      target.append(unit.text.slice(offset,start),span);
      wordNodes.push(span); offset=start+token.text.length;
    }
    target.append(unit.text.slice(offset));
    target.hidden=!prefs.english;
    by('translation').textContent=unit.translation;
    by('translation').hidden=!prefs.chinese||!unit.translation;
    const sentenceCount=loaded.sentences.length;
    const scoped=scope&&units!==allUnits;
    const count=scoped?scope.size:sentenceCount;
    const progress=scoped||units.length!==count?` · ${units.length===count?'依据':'片段'} ${current+1} / ${units.length}`:'';
    by('position').textContent=`第 ${unit.line+1} / ${sentenceCount} 句${progress}`;
    btn('prev').disabled=current===0;btn('next').disabled=current===units.length-1;
  }
  function clock(){
    if(!active())return;
    const t=player.position;
    if(marks && unitAt(t)!==current){current=unitAt(t);original();}
    const unit=here(), progress=by('progress');
    const start=marks?.end!=null?marks.start:marks?player.lower:unit.start,end=marks?.end??(marks?player.upper:unit.end);
    if(progress.min!==String(start))progress.min=start;
    if(progress.max!==String(end))progress.max=end;
    const display=Math.min(end,Math.max(start,t));
    if(Math.abs(progress.valueAsNumber-display)>.02)progress.value=display;
    const now=formatTime(t),timeLabel=now+' / '+formatTime(end);
    if(by('time').textContent!==timeLabel){by('time').textContent=timeLabel;progress.setAttribute('aria-valuetext',now);}
    let first=0,last=unit.tokens.length;
    while(first<last){const mid=(first+last)>>>1;if(unit.tokens[mid].start<=t)first=mid+1;else last=mid;}
    const next=!pendingResume&&!finished&&first&&t<unit.tokens[first-1].end?first-1:-1;
    if(next!==highlight){wordNodes[highlight]?.classList.remove('word-now');wordNodes[next]?.classList.add('word-now');highlight=next;}
  }
  function animate(){frame=0;clock();if(active()&&!audio.paused&&!document.hidden)frame=requestAnimationFrame(animate);}
  function state(){
    if(!active())return;
    const label=player.gapTimer?'暂停等待':pendingResume?'继续等待':!audio.paused?'暂停':finished?'再听一次':'播放';
    if(btn('toggle').textContent!==label)btn('toggle').textContent=label;
    btn('toggle').setAttribute('aria-pressed',String(playing()));
    btn('skip').hidden=!pendingResume;
    btn('skip').textContent=prefs.shadow?'跳过留白':'跳过等待';
    by('interval-label').hidden=prefs.shadow;
    by('shadow').disabled=Boolean(marks);
    btn('compare').disabled=Boolean(marks);
    btn('compare').title=marks?'退出 A–B 区间后可对比单句':'录下自己的跟读，与本句原声对比';
    const status=finished?(prefs.auto && current===units.length-1?'已听完最后一句':'本句复听完成'):
      marks?.end!=null?(playing()?'区间循环中':'区间已选'):marks?'请选择 B 点':
      pendingResume?(player.gapTimer?(prefs.shadow?'请跟读':'等待继续播放'):'已暂停等待'):'第 '+pass+' 遍';
    if(by('status').textContent!==status)by('status').textContent=status;
    clock();
    if(!audio.paused&&!frame&&!document.hidden)frame=requestAnimationFrame(animate);
  }
  function renderMarks(){
    by('marks').textContent=marks?`A ${preciseTime(marks.start)} · B ${marks.end==null?'待标记':preciseTime(marks.end)}`:'播放或拖动进度条，依次标记起点和终点。';
    btn('mark').textContent=marks?.end!=null?'已设置':marks?'设 B 点':'设 A 点';btn('mark').disabled=marks?.end!=null;
    btn('reset').disabled=btn('exit-range').disabled=!marks;
    by('history').replaceChildren(new Option('选择区间',''),...history.map((r,i)=>new Option(preciseTime(r.start)+' 至 '+preciseTime(r.end),String(i))));
    by('history').disabled=!history.length;
  }
  function clearTimer(){
    player.cancelGap();clearInterval(countdown);countdown=0;
  }
  function cancelTransition(){
    clearTimer();pendingResume=null;
    by('countdown').textContent='';
  }
  function showTimeLeft(ms){
    // 读屏只播报“请跟读”一次，秒数不放进 live region。
    const text=Math.max(0,Math.ceil(ms/1000))+' 秒';
    if(by('countdown').textContent!==text)by('countdown').textContent=text;
  }
  function waitGap(){
    deadline=performance.now()+gapLeft;
    showTimeLeft(gapLeft);
    countdown=setInterval(()=>showTimeLeft(deadline-performance.now()),250);
    player.gapTimer=setTimeout(pendingResume,gapLeft);
    state();
  }
  function showReading(){
    if(host.querySelector('.ls-options details[open] :focus'))return;
    const text=host.querySelector('.ls-reading').getBoundingClientRect();
    const panel=host.getBoundingClientRect();
    if(text.bottom<=panel.top||text.top<panel.top-8)host.scrollTop=0;
  }
  function scopedUnits(){
    if(scope&&units===allUnits)units=allUnits.filter(u=>scope.has(u.line));
  }
  function move(to,play){
    cancelTransition();
    if(marks&&scope){
      const target=units[to]?.start??player.position;
      scopedUnits();to=unitAt(target);
    }
    marks=null;current=Math.max(0,Math.min(to,units.length-1));pass=1;finished=false;
    if(!play)audio.pause();
    player.seek(here().start); original(); renderMarks();
    if(play){showReading();player.start();}state();
  }
  function scrub(to){
    cancelTransition();finished=false;
    if(marks?.end!=null)to=Math.min(marks.end-.01,Math.max(marks.start,to));
    if(!marks)to=Math.min(here().end-.01,Math.max(here().start,to));
    player.seek(to);player.tick();state();
  }
  function toggle(){
    if(comparison){audio.pause();return;}
    if(player.gapTimer&&pendingResume){
      gapLeft=Math.max(0,deadline-performance.now());
      clearTimer();showTimeLeft(gapLeft);state();return;
    }
    if(playing()){player.cancelGap();audio.pause();state();return;}
    // 等待时暂停会取消定时器；手动继续时才执行原定的复听或换句。
    if(pendingResume){waitGap();return;}
    if(marks&&player.position>=player.upper-.01)player.seek(marks.start);
    else if(finished){pass=1;finished=false;player.seek(here().start);}
    showReading();player.start();state();
  }
  function ended(){
    if(comparison){comparison.ended();return;}
    if(!active()||finished||pendingResume)return;
    if(marks?.end!=null){player.seek(marks.start);if(audio.paused)player.start();return;}
    if(marks){
      // 允许把当前篇末设为 B 点，但不进到下一篇。
      audio.pause();
      if(loaded.unit)player.seek(player.upper);
      state();return;
    }
    const unit=here(),again=prefs.repeat==='infinite'||pass<Number(prefs.repeat);
    const last=!again&&(!prefs.auto||current===units.length-1);
    const resume=()=>{
      cancelTransition();if(!active()||loaded!==player.lesson)return;
      if(last){finished=true;audio.pause();player.seek(Math.max(unit.start,unit.end-.02));state();}
      else if(again){pass++;player.seek(unit.start);player.start();state();}
      else move(current+1,true);
    };
    const gap=prefs.shadow?speakingGap(unit,audio.playbackRate):last?0:
      prefs.interval.endsWith('x')?(unit.end-unit.start)*Number(prefs.interval.slice(0,-1)):Number(prefs.interval);
    if(gap>0){pendingResume=resume;gapLeft=gap*1000;audio.pause();waitGap();}else resume();
  }
  function close(){
    if(!active())return;
    compareVersion++;
    comparison?.close();
    cancelTransition();clearTimeout(player.timer);audio.pause();cancelAnimationFrame(frame);frame=0;
    player.training=null;player.segment=null;
    if(previousLoop&&loaded===player.lesson)player.setLoop(true);
    host.hidden=true;marks=null;loaded=null;
    if(host.contains(document.activeElement)&&returnFocus?.isConnected)returnFocus.focus({preventScroll:true});
  }
  function open(index){
    if(!player.lesson?.sentences.length)return;
    const lines=getLines?.();
    const selected=Array.isArray(lines)?new Set(lines.filter(i=>Number.isInteger(i)&&player.lesson.sentences[i])):null;
    const nextScope=selected?.size===player.lesson.sentences.length?null:selected;
    if(nextScope?.size===0){close();return false;}
    if(active()&&loaded===player.lesson){
      const sameScope=scope===nextScope||(scope&&nextScope&&scope.size===nextScope.size&&[...scope].every(i=>nextScope.has(i)));
      if(!sameScope){scope=nextScope;units=trainingUnits();move(Math.max(0,Number.isInteger(index)?units.findIndex(u=>u.line===index):unitAt(player.position)),playing());}
      else if(Number.isInteger(index))controller.goLine(index,playing());
      return true;
    }
    scope=nextScope;
    returnFocus=document.activeElement;loaded=player.lesson;previousLoop=player.loop;
    const wasPlaying=playing(), t=player.position;
    audio.pause();player.setLoop(false);player.training=controller;
    units=trainingUnits();
    current=Number.isInteger(index)?Math.max(0,units.findIndex(u=>u.line===index)):unitAt(t);
    const rows=read(historyKey(),[]);
    history=player.markers(rows);
    for(const name of ['repeat','interval'])by(name).value=prefs[name];
    for(const name of ['auto','split','english','chinese','shadow'])by(name).checked=prefs[name];
    by('speed').value=String(audio.playbackRate);
    host.hidden=false;host.scrollTop=0;pass=1;finished=false;marks=null;by('notice').hidden=true;
    for(const panel of host.querySelectorAll('details'))panel.open=false;
    player.seek(Number.isInteger(index)||t>=here().end||t<here().start?here().start:t);
    original();renderMarks();state();by('heading').focus({preventScroll:true});
    if(wasPlaying)player.start();
    return true;
  }
  const controller={open,close,toggle,ended,scrub,
    goLine(line,play=true){const i=units.findIndex(u=>u.line===line);if(i>=0)move(i,play);},
    boundary:()=>marks?(marks.end??NaN):here().end};
  function exit(){
    close();
    document.dispatchEvent(new CustomEvent('tingye:listen-mode-exit'));
  }
  async function compare(){
    if(comparison||marks)return;
    const version=++compareVersion,unit=here(),track=loaded;
    // 对比独立于每句的复听遍数。只打开录音面板不应改变主播放器的断点。
    const prior=player.position;
    cancelTransition();audio.pause();state();
    try{
      // 只有主动打开对比窗口才加载波形工具，打开窗口本身也不触发录音授权。
      const {openComparison}=await import('./shadow-compare.js');
      if(version!==compareVersion||!active()||track!==player.lesson||here()!==unit||marks||document.hidden)return;
      cancelTransition();audio.pause();
      comparison=openComparison({host,player,unit,onClose:()=>{
        comparison=null;
        if(version===compareVersion&&active()){
          if(player.position!==prior)player.seek(prior);
          state();btn('compare').focus({preventScroll:true});
        }
      }});
    }catch{
      if(active()&&version===compareVersion){
        by('notice').hidden=false;by('notice').textContent='跟读对比暂时未能打开，请检查网络后重试。';
      }
    }
  }
  host.addEventListener('keydown',event=>{
    if(active()&&event.key==='Escape'){
      event.preventDefault();event.stopPropagation();
      const panel=event.target.closest('details[open]');
      if(panel){panel.open=false;panel.querySelector('summary').focus();}
      else exit();
      return;
    }
    if(!active()||event.altKey||event.ctrlKey||event.metaKey||event.repeat||
      event.target.closest('button,input,select,a,summary,textarea'))return;
    if(!['ArrowLeft','ArrowRight',' '].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    if(event.key===' ')toggle();
    else if(event.key==='ArrowLeft'&&current>0)move(current-1,playing());
    else if(event.key==='ArrowRight'&&current<units.length-1)move(current+1,playing());
  });
  host.addEventListener('click',event=>{
    const action=event.target.closest('[data-do]')?.dataset.do;if(!active()||!action)return;
    if(action==='exit'){exit();return;}
    if(action==='compare'){compare();return;}
    if(action==='skip'){pendingResume?.();btn('toggle').focus({preventScroll:true});return;}
    if(action==='toggle')toggle();
    if(action==='prev'||action==='next')move(current+(action==='next'?1:-1),playing());
    if(action==='back')scrub(player.position-2);
    if(action==='mark'){
      if(!marks){
        if(player.position+.25>player.upper){by('status').textContent='请先退回至少 0.25 秒，再标记 A 点。';return;}
        cancelTransition();finished=false;marks={start:player.position,end:null};
        // 复习范围可能只含少数依据句；跨句标记时必须临时展示区间里真实朗读的原句。
        units=allUnits;current=unitAt(player.position);original();
      }
      else if(player.position>=marks.start+.25){
        marks={start:marks.start,end:player.position};
        const all=player.addMarker(read(historyKey(),[]),marks);
        history=player.markers(all);
        remember(historyKey(),all);player.seek(marks.start);player.start();
      }else{by('status').textContent='请在 A 点至少 0.25 秒后标记 B 点。';return;}
      renderMarks();player.tick();state();
    }
    if(action==='reset'||action==='exit-range'){
      cancelTransition();marks=null;finished=false;pass=1;
      scopedUnits();current=unitAt(player.position);original();scrub(player.position);renderMarks();
      if(action==='reset')btn('mark').focus();
      else{const panel=btn('mark').closest('details');panel.open=false;panel.querySelector('summary').focus();}
      state();
    }
  });
  host.addEventListener('input',e=>{if(active()&&e.target===by('progress'))scrub(Number(e.target.value));});
  host.addEventListener('change',e=>{
    if(!active())return;
    const name=e.target.dataset.ls;if(!name)return;
    if(name==='history'&&e.target.value!==''){
      const r=history[Number(e.target.value)];if(r){
        cancelTransition();finished=false;marks={...r};units=allUnits;current=unitAt(r.start);original();
        player.seek(r.start);player.start();renderMarks();state();
      }return;
    }
    if(name==='speed'){audio.playbackRate=Number(e.target.value);onRateChange?.(audio.playbackRate);return;}
    if(!Object.hasOwn(defaults,name))return;
    prefs[name]=e.target.type==='checkbox'?e.target.checked:e.target.value;remember(settingsKey,prefs);
    if(name==='split'){units=trainingUnits();move(unitAt(player.position),playing());}
    else if(name==='english'||name==='chinese')original();
    else{if(pendingResume){player.seek(here().start);}cancelTransition();pass=1;finished=false;}
    state();
    if(name==='shadow'&&matchMedia('(min-width:620px) and (max-height:520px)').matches)showReading();
  });
  for(const event of ['playing','pause','timeupdate','seeked','ratechange'])audio.addEventListener(event,state);
  document.addEventListener('visibilitychange',state);
  document.addEventListener('tingye:listen-mode',e=>{if(e.detail?.mode==='intensive')open(e.detail.index);else close();});
  window.addEventListener('hashchange',()=>{if(!location.hash.startsWith('#studio'))close();});
  window.addEventListener('pagehide',close);
  return controller;
}
