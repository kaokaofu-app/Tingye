import {sectionsOf, sectionStarts, materialName, materialRange} from './exam-sections.mjs';
import { icon } from './icons.js';
import { formatTime } from './player.js';
import { mountScoreArt } from './score-art.js';
import { validExam, finishedExam, completedAttempt } from './exam-state.mjs';

const currentKey = 'tingye.exam.v1';
const recoveryKey='tingye.exam.recover.v1';
const resultKey = id => 'tingye.exam.result.v1.' + id;
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
import {escapeHtml as esc} from './html.js';
const uniqueId = () => globalThis.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2);
const examSeconds = paper => Math.max(Math.ceil(paper.audio.duration), Math.round(paper.exam.minutes * 60));
const outcome = (paper, run, index) => run.choices[index] === null ? 'blank' : run.choices[index] === paper.questions[index].answer ? 'right' : 'wrong';
const statusText = {right:'答对', wrong:'答错', blank:'未答', answered:'已答', empty:'未答'};
const scoreClass = (state) => 'exam-status-' + state;

function readSaved(key) {
  try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch { return null; }
}
function stamp(date) {
  return new Intl.DateTimeFormat('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false}).format(date);
}
function action(label, kind, css = 'outline', symbol = '', attributes = '') {
  return `<button type="button" class="${css}" data-exam-action="${kind}" ${attributes}>${symbol ? icon(symbol,17) : ''}${esc(label)}</button>`;
}
function sectionRange(section) {
  return `第 ${section.startQuestion}–${section.endQuestion} 题`;
}
function paperEdition(paper) {
  return [paper.level, paper.exam.set != null ? `第 ${paper.exam.set} 套` : paper.subtitle].filter(Boolean).join(' · ') || '完整听力试卷';
}
function editionLine(paper,showLevel=true) {
  const {year, month, set} = paper.exam;
  const issue = year && month ? `${year}.${String(month).padStart(2,'0')}` : '';
  const ordinal = ['','一','二','三','四','五','六','七','八','九'][set] || set;
  const parts = [showLevel&&paper.level,issue,ordinal ? `第${ordinal}套` : paper.subtitle].filter(Boolean);
  return parts.map(esc).join('<i aria-hidden="true">/</i>');
}
function subject(paper) {
  if (paper.level === 'CET-4') return '四级听力';
  if (paper.level === 'CET-6') return '六级听力';
  return paper.title;
}
function levelName(level) {
  return ({'CET-4':'英语四级','CET-6':'英语六级'})[level] || level || '其他试卷';
}
function dateLabel(paper) {
  const {year,month,set} = paper.exam;
  return year && month ? `${year} 年 ${month} 月${set ? ' · 第 '+set+' 套' : ''}` : paper.title;
}
export function createExamDesk({root, library, onReview, onFinish, onActive, toast,volume}) {
  const tabId = uniqueId();
  const papers = library.filter(paper => paper.exam && paper.audio?.src && paper.questions?.length)
    .sort((a,b) => (Number(b.exam.year)||0)-(Number(a.exam.year)||0)
      || (Number(b.exam.month)||0)-(Number(a.exam.month)||0)
      || String(a.level).localeCompare(String(b.level))
      || (Number(a.exam.set)||0)-(Number(b.exam.set)||0)
      || a.title.localeCompare(b.title,'zh-CN'));
  const paperFor = id => papers.find(paper => paper.id === id);
  const usable = value => validExam(value,paperFor(value?.paperId));
  const saved = readSaved(currentKey);
  let run = usable(saved) ? saved : null;
  let paper = paperFor(run?.paperId) || papers[0];
  let recording = null;
  let detachSound,preview;
  let soundState = 'idle';
  let attemptStartPending = false;
  let finishing = false;
  let forceReady = false;
  let timerId = 0;
  let lastMark = -1;
  let lastLock = false;
  let warnedStorage = false;
  // 只在第一次写入失败时保留当时读到的版本。另一窗口接管后不能用本页草稿覆盖它。
  let unsavedActive=null, displacedDraft=null;
  const checked=new Set();
  let disposed = false;
  let lastAttemptShown = '';
  let sectionFocus = -1;
  let reopenCard = false;
  const mobilePaper = window.matchMedia('(max-width: 760px)');
  // 标题和倒计时在同一行。按实际高度定位题号，字体放大、旋转或切换风格都不依赖固定像素。
  const bannerSize = new ResizeObserver(([entry])=>{
    const banner=entry.target;
    if(banner.isConnected)banner.parentElement.style.setProperty('--exam-banner-height',banner.offsetHeight+'px');
  });
  const localResults = new Map();
  let pending=null;
  const saveWarning=()=>`<div class="exam-save-warning" role="alert" data-exam-save-warning ${pending||warnedStorage?'':'hidden'}>
    <span>${pending?'已交卷，成绩或错题尚未完整保存。请保留本页，检查存储空间后重试。':'本次进度暂时只能保存在当前页，请勿关闭或刷新。'}</span>
    ${pending?action('重新保存','save-again','outline'):''}</div>
    <details class="exam-displaced" data-exam-displaced hidden><summary>另一页已接管，查看本页未保存的选择</summary><p></p></details>`;
  const $ = selector => root.querySelector(selector);
  const mounted = () => !!$('[data-exam-desk]');
  const active = () => run?.status === 'active';
  const owns=()=>active()&&run.owner===tabId;
  function showDisplaced(){
    const item=$('[data-exam-displaced]');
    if(!item)return;
    item.hidden=!displacedDraft || displacedDraft.id!==run?.id;
    if(!item.hidden)item.querySelector('p').textContent=displacedDraft.text;
  }
  function updateWarning(){
    const warning=$('[data-exam-save-warning]');
    if(warning)warning.hidden=!pending && !warnedStorage;
    showDisplaced();
  }
  function rawAttempt() {
    try{return localStorage.getItem(currentKey);}catch{return undefined;}
  }
  function saveActive(attempt,claim=false) {
    const base=rawAttempt();
    if(write(currentKey,attempt)){
      warnedStorage=false;
      unsavedActive=null;
      updateWarning();
      return true;
    }
    if(claim){
      // 抢不到写入权时不能在新窗口启动第二份音频。
      warnedStorage=false;
      updateWarning();
      toast?.('此页无法接管，请在原窗口继续或先腾出浏览器存储空间。');
      return false;
    }
    unsavedActive??={base,id:attempt.id};
    return true;
  }

  function write(key, value, beforeStart=false) {
    try {
      if(!checked.has(key)){
        const old=localStorage.getItem(key);
        if(old!=null&&!usable(readSaved(key))){
          const backup=key+'.unreadable';
          const prior=localStorage.getItem(backup);
          if(prior && prior!==old)throw Error('请先保留旧模考记录');
          if(!prior)localStorage.setItem(backup,old);
        }
        checked.add(key);
      }
      localStorage.setItem(key, JSON.stringify(value));return true;
    }
    catch {
      if(beforeStart)return false;
      if (!warnedStorage) toast?.('浏览器无法保存模考进度，请在本页完成答题。');
      warnedStorage = true;
      const warning=$('[data-exam-save-warning]');
      if(warning)warning.hidden=false;
      return false;
    }
  }
  function updateLock() {
    const locked = active();
    if (locked !== lastLock) { lastLock = locked; onActive?.(locked); }
  }
  function readLatest() {
    const raw=rawAttempt();
    let latest=null;
    try{latest=raw?JSON.parse(raw):null;}catch{ /* 损坏的旧记录另行保留。 */ }
    if(latest?.status==='active' && usable(latest)){
      const completed=readSaved(resultKey(latest.paperId));
      if(completedAttempt(latest,completed,paperFor(latest.paperId)))latest=completed;
    }
    if(pending && latest?.id===pending.id && latest.status==='active')return pending;
    if(unsavedActive && active() && unsavedActive.id===run.id){
      if(raw===unsavedActive.base && !(latest?.id===run.id && latest.status==='done'))return run;
      if(latest?.id===run.id && usable(latest)){
        const differences=run.choices.flatMap((v,i)=>v===latest.choices[i]?[]:['第 '+(i+1)+' 题 '+(letters[v]||'未选')]);
        if(differences.length)displacedDraft={id:run.id,text:differences.join('，')+'。接管后的答卷保持不变。'};
      }
      unsavedActive=null;
      warnedStorage=false;
      updateWarning();
    }
    return usable(latest) ? latest : (active()?null:run);
  }
  // 两份成绩都用同一场次 ID。浏览器写入中断后按 ID 补齐，不能给同一题再记一次作答。
  function saveFinished(snapshot) {
    const live=readSaved(currentKey), stored=readSaved(resultKey(snapshot.paperId));
    const same=!live||live.id===snapshot.id||!usable(live);
    const validPrevious=usable(stored)&&stored.status==='done'&&stored.paperId===snapshot.paperId;
    if(validPrevious&&stored.id!==snapshot.id&&stored.finishedAt>=snapshot.finishedAt){
      clearPending(snapshot);localResults.delete(snapshot.paperId);
      return true;
    }
    pending=snapshot;
    localResults.set(snapshot.paperId,snapshot);
    // sessionStorage 是同标签页的恢复副本，正常提交立即清除，绝不进入问答、日志或数据导出。
    try{sessionStorage.setItem(recoveryKey,JSON.stringify(snapshot));}catch{}
    if(same)write(currentKey,{...snapshot,pendingStudy:true});
    const archive=validPrevious&&stored.id===snapshot.id || write(resultKey(snapshot.paperId),snapshot);
    let study=false;
    try{study=onFinish?.(paperFor(snapshot.paperId),snapshot.choices.slice(),snapshot.finishedAt)!==false;}
    catch{toast?.('错题尚未保存，请检查存储空间后重试。');}
    const current=!same || (archive && study && write(currentKey,snapshot));
    if(current && archive && study){
      clearPending(snapshot);
      warnedStorage=false;
      return true;
    }
    return false;
  }
  function clearPending(snapshot) {
    if(pending?.id===snapshot.id)pending=null;
    try{if(JSON.parse(sessionStorage.getItem(recoveryKey))?.id===snapshot.id)sessionStorage.removeItem(recoveryKey);}catch{}
  }
  function restorePending() {
    let recovery;
    try{recovery=JSON.parse(sessionStorage.getItem(recoveryKey));}catch{}
    const archived=run&&readSaved(resultKey(run.paperId));
    if(completedAttempt(run,archived,paperFor(run?.paperId)))run=archived;
    if(run?.status==='done'&&run.pendingStudy===true)recovery=run;
    if(!usable(recovery)||recovery.status!=='done')return;
    const snapshot=finishedExam(recovery,recovery.reason==='time'?'time':'manual',recovery.finishedAt);
    if(!run||run.id===snapshot.id){run=snapshot;paper=paperFor(snapshot.paperId);}
    saveFinished(snapshot);
  }
  function changeAttempt(apply,claim=false,starting=false) {
    const latest = readLatest();
    if (!latest || latest.id !== run?.id || latest.status !== 'active'||(!claim&&latest.owner!==tabId)) return false;
    const takeover=claim && latest.owner!==tabId;
    const next=takeover||starting?{...latest}:latest;
    apply(next);
    if(starting){
      // 第一秒和截止时间必须同时留存，避免刷新、接管或存储失败让同一场模考重新计时。
      delete next.reserve;
      if(!write(currentKey,next,true))return false;
    }else if(!saveActive(next,takeover))return false;
    run=next;
    return true;
  }
  function resultFor(selected) {
    const current=readSaved(currentKey);
    return [localResults.get(selected.id),readSaved(resultKey(selected.id)),current]
      .filter(item=>item?.status==='done'&&item.paperId===selected.id&&usable(item))
      .sort((a,b)=>b.finishedAt-a.finishedAt)[0]||null;
  }
  function stopSound() {
    const old = recording;
    recording = null;
    detachSound?.();detachSound=null;
    if (old) {
      old.pause();
      old.removeAttribute('src');
      old.load();
    }
  }
  function levelControls(showTest=false){
    return '<div class="exam-volume" data-exam-volume>'+
      '<button type="button" data-exam-action="toggle-sound" aria-label="静音"></button>'+
      '<input type="range" min="0" max="100" aria-label="模考音量" data-exam-level>'+
      (showTest?'<button type="button" data-exam-action="preview" aria-pressed="false">试音 5 秒</button>':'')+
      '</div>';
  }
  function paintLevel(){
    const control=$('[data-exam-volume]');
    if(!control)return;
    const {muted,volume:level}=volume.level;
    const toggle=control.querySelector('[data-exam-action="toggle-sound"]');
    const restore=muted?'取消静音':'静音';
    toggle.setAttribute('aria-label',restore);toggle.title=restore;
    const silent=String(muted);
    if(control.dataset.muted!==silent){
      control.dataset.muted=silent;
      toggle.innerHTML=icon(muted?'muted':'volume',18)+(muted?'<span>已静音</span>':'');
    }
    const range=control.querySelector('input');
    range.value=String(Math.round(level*100));
    range.setAttribute('aria-valuetext',(muted?'静音 · ':'')+range.value+'%');
    const test=control.querySelector('[data-exam-action="preview"]');
    if(test){
      test.disabled=muted;
      test.setAttribute('aria-pressed',String(Boolean(preview)));
      test.textContent=preview?'停止试音':'试音 5 秒';
    }
  }
  function stopPreview(){
    if(!preview)return;
    const {element,detach}=preview;
    preview=null;
    detach();
    element.onplaying=element.onended=element.onerror=element.ontimeupdate=null;
    element.pause();element.removeAttribute('src');element.load();
    paintLevel();
  }
  function trySound(){
    if(preview)return stopPreview();
    if(active()||volume.level.muted||!paper)return;
    // 只用本卷开头的报幕试音，不创建答卷、不写入播放记录，也不能在模考中重听。
    const element=new Audio();
    const off=volume.bind(element,false,{pause:stopPreview});
    const live=()=>preview?.element===element;
    const done=()=>{if(live())stopPreview();};
    const failed=()=>{if(live()){stopPreview();toast?.('试音暂时无法播放，请检查录音连接后重试。');}};
    let timer=setTimeout(failed,14000);
    preview={element,detach:()=>{clearTimeout(timer);off();}};
    element.disableRemotePlayback=true;
    element.onplaying=()=>{
      if(!live())return;
      clearTimeout(timer);
      timer=setTimeout(done,Math.max(0,5000-element.currentTime*1000));
    };
    element.ontimeupdate=()=>{if(element.currentTime>=5)done();};
    element.onended=done;
    element.onerror=failed;
    element.src=paper.audio.src+'#t=0,5';
    paintLevel();
    element.play()?.catch(failed);
  }
  const unsubscribeVolume=volume.subscribe(({muted})=>{
    if(muted)stopPreview();
    paintLevel();
  });
  const changeLevel=e=>{
    if(e.target.matches('[data-exam-level]'))volume.adjust(Number(e.target.value)/100);
  };
  function updateTimer() {
    clearInterval(timerId);
    timerId = active() ? setInterval(tick, 400) : 0;
  }
  function elapsed() {
    return run?.startedAt ? Math.max(0,(Date.now() - run.startedAt) / 1000) : 0;
  }
  function remaining() {
    return run?.endsAt ? Math.max(0, Math.ceil((run.endsAt - Date.now()) / 1000)) : examSeconds(paper);
  }
  function rememberAudio() {
    const pos = recording?.currentTime || 0;
    if (active() && run.owner === tabId && pos > (run.heardTo || 0)) {
      changeAttempt(current => { current.heardTo = Math.max(current.heardTo || 0, pos); });
    }
  }
  function setSoundState(next) {
    if (soundState === next) return;
    soundState = next;
    updateSound();
  }
  function audioLength() { return Number.isFinite(recording?.duration) ? recording.duration : paper.audio.duration; }
  function refreshPosition() {
    if (!recording || !active() || !run.startedAt || !Number.isFinite(recording.duration)) return;
    const target = Math.max(run.heardTo || 0, elapsed());
    if (target >= recording.duration) {
      stopSound(); setSoundState('ended'); return;
    }
    if (target - recording.currentTime > .35) recording.currentTime = target;
  }
  function openSound(recovering) {
    if (!active()) return;
    if (run.startedAt && elapsed() >= paper.audio.duration) { setSoundState('ended'); return; }
    stopSound();
    const element = new Audio();
    recording = element;
    detachSound=volume.bind(element,false,{exam:true});
    element.preload = 'auto';
    element.loop = false;
    element.defaultPlaybackRate = 1;
    element.playbackRate = 1;
    element.disableRemotePlayback = true;
    element.controls = false;
    const live = () => recording === element && owns();
    setSoundState('loading');
    element.addEventListener('loadedmetadata', () => {
      if (!live()) return;
      if (run.startedAt) {
        const total = Math.max(Math.ceil(element.duration || 0), examSeconds(paper));
        if (run.endsAt < run.startedAt + total * 1000) changeAttempt(current => { current.endsAt = current.startedAt + total * 1000; });
        refreshPosition();
      }
    });
    element.addEventListener('playing', () => {
      if (!live()) return;
      if (!run.startedAt) {
        const now = Date.now();
        const total = Math.max(Math.ceil(audioLength()), examSeconds(paper));
        const saved=changeAttempt(current => { if (!current.startedAt) { current.startedAt = now; current.endsAt = now + total * 1000; } },false,true);
        if(!saved){
          stopSound();
          const current=readLatest();
          if(current?.id===run.id&&current?.owner===tabId&&current.status==='active'&&!current.startedAt){
            setSoundState('storage');
          }else show();
          return;
        }
      } else if (recovering || soundState === 'buffering') {
        refreshPosition();
      }
      if (!live()) return;
      recovering = false;
      setSoundState('playing');
      tick();
    });
    for (const name of ['waiting','stalled']) element.addEventListener(name, () => {
      if (live() && element.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) setSoundState(run.startedAt ? 'buffering' : 'loading');
    });
    element.addEventListener('pause', () => { if (live() && !element.ended) { rememberAudio(); setSoundState('resume'); } });
    element.addEventListener('ended', () => { if (live()) { rememberAudio(); setSoundState('ended'); } });
    element.addEventListener('error', () => { if (live()) { rememberAudio(); setSoundState('error'); } });
    element.src = paper.audio.src;
    const promise = element.play();
    promise?.catch(error => {
      if (!live() || error.name === 'AbortError') return;
      setSoundState(error.name === 'NotAllowedError' ? 'resume' : 'error');
    });
  }
  function takeSound() {
    if (!changeAttempt(current => { current.owner = tabId; },true)) { show();return; }
    // 接管前一窗口可能正准备交卷，不应沿用它的弹窗和音频授权。
    updateSound();
    openSound(Boolean(run.startedAt));
  }
  function updateSound() {
    const label = $('[data-exam-sound]');
    const controls = $('[data-exam-recovery]');
    if (!label || !controls || !active()) return;
    const states = {
      loading:'正在载入整卷录音…',
      storage:'计时未能保存，模考还没开始。请检查浏览器存储后重试，或取消本次开考。',
      playing:'原声播放中 · 1.0×',
      buffering:'录音正在缓冲，考试计时继续。',
      ended:'原声播放时段已结束，可以检查选项。',
      resume:run.startedAt ? '浏览器中断了声音。点继续播放，接回当前考场时间。' : '浏览器需要你点一下才能播放并开始计时。',
      other:'进度已恢复。在本页继续后，其他窗口将暂停作答。',
      error:run.startedAt ? '录音连接中断。请重试，录音将从当前考场时间继续。' : '录音尚未载入，计时还没开始。请检查本机音频或网络后重试。'
    };
    if(!owns())soundState='other';
    const display = states[soundState] || states.other;
    label.closest('.exam-sound-strip').dataset.state = soundState;
    if (label.textContent !== display) label.textContent = display;
    const retry = ['resume','other','error','buffering','storage'].includes(soundState);
    const actionText = soundState==='storage'?'重新开考':soundState==='other'?'在此继续': ['error','buffering'].includes(soundState) ? '重试录音' : '继续播放';
    const old = controls.querySelector('button');
    if (retry && (!old || old.textContent !== actionText)) controls.innerHTML = action(actionText,'resume','exam-recover','volume');
    if (!retry && old) controls.replaceChildren();
    const cancel = $('[data-exam-action="cancel-load"]');
    if (cancel) cancel.hidden = !owns() || Boolean(run.startedAt) || !['loading','resume','error','other','storage'].includes(soundState);
    root.querySelectorAll('[data-exam-question]').forEach(field => { field.disabled = !run.startedAt||!owns(); });
    const submit = $('[data-exam-action="submit"]');
    if (submit) submit.disabled = !run.startedAt||!owns();
    const sheet = $('.exam-taking-grid');
    if (sheet) sheet.hidden = !run.startedAt;
    const mobileCard = $('[data-exam-action="open-card"]');
    if (mobileCard) mobileCard.hidden = !run.startedAt;
  }
  function tick() {
    if (!active() || disposed) return;
    const seconds = remaining();
    if (run.startedAt && !seconds) { finish('time'); return; }
    if (owns() && run.startedAt && elapsed() >= audioLength() + .3 && (soundState !== 'playing' || recording?.paused)) { stopSound(); setSoundState('ended'); }
    const clock = $('[data-exam-clock]');
    if (clock) {
      clock.textContent = formatTime(seconds);
      const cardClock = $('[data-exam-card-clock]');
      if (cardClock) cardClock.textContent = formatTime(seconds);
      clock.classList.toggle('urgent', seconds <= 60);
      const showTime = $('[data-exam-elapsed]');
      const position = Math.min(audioLength(), recording && !recording.paused ? recording.currentTime : elapsed());
      if (showTime) showTime.textContent = formatTime(position);
      const played = $('[data-exam-sound-progress]');
      if (played) { played.max = audioLength(); played.value = position; }
    }
    const now = Math.floor(elapsed()/6);
    if (now !== lastMark && soundState === 'playing') { lastMark = now; rememberAudio(); }
  }

  function pickPaper(selected) {
    if (papers.length < 2) return '';
    const levels = [...new Set(papers.map(p => p.level))].sort();
    const levelButtons = levels.map(level => {
      const label = levelName(level);
      const caption = /^CET-[46]$/.test(level) ? '<span class="exam-level-prefix">英语</span>'+label.slice(2) : esc(label);
      return `<button type="button" class="exam-level" data-exam-action="level" data-level="${esc(level)}" aria-label="${esc(label)}" aria-pressed="${selected.level===level}">${caption}</button>`;
    }).join('');
    return `<div class="exam-selector"><div class="exam-levels" role="group" aria-label="考试级别">${levelButtons}</div>
      <label class="exam-pick"><span>考期与套卷</span><select data-exam-pick aria-label="选择模考试卷">${levels.map(level => `<optgroup label="${esc(levelName(level))}">${papers.filter(p=>p.level===level).map(p => `<option value="${esc(p.id)}"${p.id === selected.id ? ' selected':''}>${esc(dateLabel(p))}</option>`).join('')}</optgroup>`).join('')}</select></label></div>`;
  }
  function hero(selected) {
    const last = resultFor(selected);
    const count = selected.questions.length;
    const duration = examSeconds(selected);
    const listenTime = formatTime(selected.audio.duration);
    const reviewSeconds = duration - Math.round(selected.audio.duration);
    const reviewWindow = reviewSeconds > 0 ? `录音播完后约有 ${Math.floor(reviewSeconds/60) ? Math.floor(reviewSeconds/60)+' 分 ':''}${reviewSeconds%60 ? reviewSeconds%60+' 秒':''}检查选项。` : '';
    const starts = sectionStarts(selected);
    const tracks = sectionsOf(selected).map((section,index) => {
      const digit = String(section.name || '').match(/section\s+([a-z])/i)?.[1]?.toUpperCase();
      const start = starts[index];
      const length = section.endQuestion-section.startQuestion+1;
      return `<button type="button" class="exam-track" data-exam-action="track" data-index="${index}" aria-pressed="false" aria-label="${esc(section.name)} ${esc(section.label)}，${sectionRange(section)}${start === null ? '' : '，录音位置 '+formatTime(start)}，聚焦声纹">
        <span class="exam-track-glyph" aria-hidden="true">${esc(digit || (index+1))}</span>
        <span class="exam-track-text"><strong>${esc(section.label)}</strong><small>${sectionRange(section)}<span class="exam-track-count"> · ${length} 题</span></small></span>
        ${start === null ? '' : `<time title="分段录音位置">${formatTime(start)}</time>`}
      </button>`;
    }).join('');
    return `<div class="exam-desk" data-exam-desk data-exam-phase="ready">${saveWarning()}
      ${pickPaper(selected)}
      <section class="exam-hero" aria-label="${esc(selected.title)}，${esc(paperEdition(selected))}">
        <div class="exam-hero-copy">
          <div class="exam-edition">${editionLine(selected)}</div>
          <h1 class="exam-display-title"><span>${esc(subject(selected))}</span><em>全真模考</em></h1>
          <div class="exam-specs"><span>${count} 道单选</span><span>限时 ${duration % 60 === 0 ? duration/60 + ' 分钟' : formatTime(duration)}</span><span>原声一遍</span></div>
          ${selected.exam.shortenedPauses?'<p class="exam-pauses-note">这份原声缩短了部分答题停顿，倒计时仍按考试时长。</p>':''}
          <div class="exam-starts">${action('开始全真模拟','start','exam-start','play')}${last ? action('上次成绩','previous','exam-last') : ''}</div>
          ${levelControls(true)}
          <p class="exam-start-error" data-exam-start-error role="alert" hidden>浏览器未能保存开考记录，模考还没开始。请允许本站保存数据，或先备份学习记录、腾出空间后重试。</p>
        </div>
        <figure class="exam-art"><div class="exam-art-caption"><span>整卷原声</span><span class="exam-art-focus" data-exam-art-focus aria-live="polite"></span></div>
          <img class="exam-print" loading="lazy" decoding="async" src="/art/headphones.svg" width="221" height="206" alt="">
          <div class="exam-art-field"><canvas data-exam-art role="img" aria-label="${esc(selected.title)}原版录音的音量峰值图"></canvas></div>
          <figcaption><span>00:00</span><i aria-hidden="true"></i><span>${listenTime}</span></figcaption>
        </figure>
      </section>
      <section class="exam-tracklist" aria-label="试卷录音结构">
        <div class="exam-index-head"><h2>录音结构</h2><p>点选分段可查看声纹，录音在开考时播放。</p></div>
        <div class="exam-tracks">${tracks}</div>
      </section>
      <details class="exam-rules"><summary><span>${icon('info',15)} 考试规则</span>${icon('down',14)}</summary>
        <p>请先调好音量。整卷原声连续播放一遍，题目在录音中播报，卷面显示四个选项。${reviewWindow}到时自动交卷，交卷后可精听对应原句。</p>
      </details></div>`;
  }
  function updateArt(index) {
    const canvas = $('[data-exam-art]');
    if (!canvas || !paper) return;
    sectionFocus = index;
    const sections = sectionsOf(paper), starts = sectionStarts(paper), total = paper.audio.duration;
    if (total > 0 && starts.every((start,i) => start !== null && (i === 0 || start > starts[i-1]))) {
      canvas.dataset.sectionRanges = JSON.stringify(starts.map((start,i) => [start/total,(starts[i+1] ?? total)/total]));
    }
    canvas.dataset.sectionIndex = String(index);
    mountScoreArt(canvas,paper.audio.peaks || [],index);
    const caption = $('[data-exam-art-focus]');
    if (caption) caption.textContent = sections[index] ? `${sections[index].name} · ${sections[index].label}` : '';
    root.querySelectorAll('.exam-track').forEach((button,i) => button.setAttribute('aria-pressed',String(i === index)));
    canvas.closest('.exam-art').dataset.focused = String(index >= 0);
  }
  function optionSheet() {
    return sectionsOf(paper).map(section => {
      const entries = paper.questions.slice(section.startQuestion-1, section.endQuestion).map((q, offset) => {
        const i = section.startQuestion-1+offset;
        const flag = Boolean(run.flags?.[i]);
        const m = q.material;
        const heading = m?.from === i+1
          ? `<h3 class="listening-material"><span>${materialName(m)}</span><small>${materialRange(m)}</small></h3>` : '';
        return `${heading}${q.instructions ? '<p class="exam-directions" lang="en">'+esc(q.instructions)+'</p>' : ''}<fieldset id="exam-q-${i}" data-exam-question="${i}" class="exam-question" tabindex="-1">
          <legend><span>第 ${i+1} 题</span></legend>
          ${action(flag ? '已标记待查' : '标记待查','flag','exam-flag','bookmark',`data-index="${i}" aria-label="第 ${i+1} 题标记待查" aria-pressed="${flag}"`)}
          <div class="exam-options">${q.options.map((o,j) => `<label class="exam-option"><input type="radio" name="exam-${i}" data-exam-choice="${i}" value="${j}"${run.choices[i] === j ? ' checked':''}><span class="exam-opt-body"><b>${letters[j]}</b><span lang="en">${esc(o)}</span></span></label>`).join('')}</div>
        </fieldset>`;
      }).join('');
      return `<section class="exam-section" aria-label="${esc(section.label)}"><div class="exam-section-head"><div><small lang="en">${esc(section.name)}</small><h2>${esc(section.label)}</h2></div><span>${sectionRange(section)}</span></div>${entries}</section>`;
    }).join('');
  }
  function numbers(finished) {
    return paper.questions.map((q,i) => {
      const state = finished ? outcome(paper,run,i) : run.choices[i] === null ? 'empty' : 'answered';
      const flag = Boolean(run.flags?.[i]);
      return `<button type="button" class="exam-number ${scoreClass(state)}${flag?' exam-flagged':''}" data-exam-action="${finished ? 'review':'jump'}" data-index="${i}" aria-label="第 ${i+1} 题，${statusText[state]}${flag?'，标记待查':''}${finished ? '，精听解析':''}">${i+1}</button>`;
    }).join('');
  }
  function running() {
    return `<div class="exam-desk" data-exam-desk data-exam-phase="active">${saveWarning()}
      <section class="exam-live-banner">
        <div class="exam-live-title"><small class="exam-edition">${editionLine(paper,false)}</small><h1>${esc(subject(paper))}<span>答题</span></h1></div>
        <div class="exam-live-clock"><span>剩余时间</span><strong data-exam-clock>${formatTime(remaining())}</strong></div>
        <button type="button" class="exam-mobile-card" data-exam-action="open-card" aria-haspopup="dialog" aria-controls="exam-mobile-sheet" aria-expanded="false" hidden><span>答题卡</span><b data-exam-mobile-count>0/${paper.questions.length}</b></button>
      </section>
      <div class="exam-sound-strip"><span class="exam-sound-symbol" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i></span><span data-exam-sound role="status"></span><span data-exam-recovery></span><small><span data-exam-elapsed>00:00</span> / ${formatTime(paper.audio.duration)}</small>${action('取消开考','cancel-load','exam-text-button','','hidden')}
        ${levelControls()}
        <progress class="exam-progress exam-sound-progress" data-exam-sound-progress max="${paper.audio.duration}" value="0" aria-label="录音播放进度"></progress></div>
      <div class="exam-taking-grid"><div class="exam-sections">${optionSheet()}</div>
        <div class="exam-aside-slot"><aside class="exam-answer-card" tabindex="0" aria-labelledby="exam-card-title"><div class="exam-card-title"><h2 id="exam-card-title">答题卡</h2><small data-exam-card-clock aria-label="剩余时间">${formatTime(remaining())}</small>${action('关闭','close-card','exam-sheet-close','close','aria-label="关闭答题卡"')}</div>
          <p data-exam-count></p><progress class="exam-progress exam-card-progress" data-exam-answer-progress max="${paper.questions.length}" value="0" aria-label="答题进度"></progress><div class="exam-number-grid">${numbers(false)}</div>
          <div class="exam-key"><span><i class="answered"></i>已答</span><span><i></i>未答</span><span>${icon('bookmark',12)}待查</span></div>
          ${action('提前交卷','submit','primary exam-submit','check')}
          <button type="button" class="exam-text-button" data-toggle-look>切换界面风格</button>
        </aside></div></div>
      <dialog id="exam-mobile-sheet" class="exam-card-sheet" aria-labelledby="exam-card-title"></dialog>
      <dialog class="exam-dialog" aria-label="确认提前交卷"><div class="dialog-inner"><h2>提前交卷？</h2><p data-exam-confirm-copy></p><div class="dialog-actions">${action('继续答题','dismiss')}${action('确认交卷','confirm','primary')}</div></div></dialog>
      </div>`;
  }
  function results() {
    const counts = {right:0,wrong:0,blank:0};
    paper.questions.forEach((_,i) => { counts[outcome(paper,run,i)]++; });
    const ref = counts.wrong || counts.blank ? paper.questions.findIndex((q,i) => outcome(paper,run,i) !== 'right') : 0;
    const total = paper.questions.length;
    const filters = [['all','全部',total],['wrong','答错',counts.wrong],['blank','未答',counts.blank],['right','答对',counts.right]];
    const sections = sectionsOf(paper);
    const groups = [];
    // 始终按原题号分组，旧试卷即使缺少某段元数据也要显示每一道题。
    paper.questions.forEach((q,i) => {
      const section = sections.find(s => s.startQuestion <= i+1 && s.endQuestion >= i+1);
      if (!groups.length || groups.at(-1).section !== section) groups.push({section,rows:[]});
      const state = outcome(paper,run,i), chosen = run.choices[i];
      const answer = chosen === null ? '未选' : '所选 '+letters[chosen];
      groups.at(-1).rows.push(`<article class="exam-result-row" data-result-state="${state}">
        <span class="exam-result-index" aria-label="第 ${i+1} 题">${String(i+1).padStart(2,'0')}</span>
        <div class="exam-result-detail"><p lang="en">${esc(q.prompt)}</p><div class="exam-result-meta"><span class="exam-result-tag ${scoreClass(state)}">${statusText[state]}</span><small>${chosen===null?'':answer+' · '}正确答案 ${letters[q.answer]}</small></div></div>
        ${action('原文精听','review','exam-text-button','studio',`data-index="${i}" aria-label="第 ${i+1} 题原文精听"`)}</article>`);
    });
    const reviewList = groups.map(({section,rows}) => `<section class="result-group">
      <h3 class="result-group-heading">${section?`<span lang="en">${esc(section.name)}</span>${esc(section.label)}`:'试题'}</h3>
      <div class="exam-result-rows">${rows.join('')}</div></section>`).join('');
    return `<div class="exam-desk" data-exam-desk data-exam-phase="done">${saveWarning()}${pickPaper(paper)}
      <section class="exam-result-banner"><div class="exam-result-intro"><small class="exam-edition">${editionLine(paper)}</small><h1>${esc(subject(paper))}成绩</h1><p class="exam-submission">${run.reason === 'time' ? '到时已交卷' : '已交卷'} · ${esc(stamp(run.finishedAt))}</p>
        <div class="exam-result-actions">${action(counts.right < total ? '复盘错题与未答题':'从第 1 题开始精听','review','exam-start','studio',`data-index="${ref}"`)}${action('再考一次','prepare','exam-last')}</div></div>
        <div class="exam-result-score"><span>答对题数</span><strong>${counts.right}<small> / ${total}</small></strong>
          <div class="exam-score-strip" aria-hidden="true">${paper.questions.map((_,i) => `<i class="${scoreClass(outcome(paper,run,i))}"></i>`).join('')}</div></div></section>
      <section class="exam-results-grid" aria-labelledby="review-heading"><div class="result-toolbar">
        <h2 id="review-heading">逐题复盘</h2><details class="result-map"><summary>${icon('bank',16)} 按题号回听 ${icon('down',14)}</summary>
        <div class="exam-number-grid">${numbers(true)}</div><div class="exam-key"><span><i class="answered"></i>答对</span><span><i class="wrong"></i>答错</span><span><i></i>未答</span></div></details>
        <div class="result-filters" role="group" aria-label="按作答结果筛选">${filters.map(([id,label,n])=>`<button type="button" data-exam-action="filter-results" data-result-filter="${id}" aria-pressed="${id==='all'}" aria-controls="result-list">${label} <b>${n}</b></button>`).join('')}</div></div>
        <div id="result-list">${reviewList}<p class="result-empty" role="status" hidden></p></div></section></div>`;
  }
  function refreshNumbers() {
    const card = $('[data-exam-count]');
    if (!card || !active()) return;
    const completed = run.choices.filter(Number.isInteger).length;
    const marked = run.flags?.filter(Boolean).length || 0;
    card.textContent = `已答 ${completed} 题 · 未答 ${paper.questions.length-completed} 题${marked?' · 待查 '+marked+' 题':''}`;
    const progress = $('[data-exam-answer-progress]');
    if (progress) progress.value = completed;
    const miniCount = $('[data-exam-mobile-count]');
    if (miniCount) {
      miniCount.textContent = `${completed}/${paper.questions.length}`;
      miniCount.closest('button').setAttribute('aria-label',`答题卡，已答 ${completed} 题，共 ${paper.questions.length} 题`);
    }
    root.querySelectorAll('[data-exam-action="jump"]').forEach((button,i) => {
      const chosen = run.choices[i] !== null;
      button.classList.toggle('exam-status-answered',chosen);
      button.classList.toggle('exam-status-empty',!chosen);
      const flag = Boolean(run.flags?.[i]);
      button.classList.toggle('exam-flagged',flag);
      button.setAttribute('aria-label',`第 ${i+1} 题，${chosen?'已答':'未答'}${flag?'，标记待查':''}`);
      button.setAttribute('aria-current',run.cursor === i ? 'true' :'false');
    });
    root.querySelectorAll('[data-exam-action="flag"]').forEach(button => {
      const flag = Boolean(run.flags?.[Number(button.dataset.index)]);
      if (button.getAttribute('aria-pressed') !== String(flag)) {
        button.setAttribute('aria-pressed',String(flag));
        button.innerHTML = icon('bookmark',17) + (flag ? '已标记待查' : '标记待查');
      }
    });
  }
  function render() {
    if (disposed) return;
    bannerSize.disconnect();
    stopPreview();
    closeCard(false);
    reopenCard = false;
    const modal = $('.exam-dialog[open]');
    modal?.close();
    if (!paper) {
      root.innerHTML = `<div data-exam-desk class="empty"><span class="empty-icon">${icon('studio',25)}</span><h3>暂时没有整卷录音</h3><p>完整试卷加入本机题库后，会在这里开放模考。</p></div>`;
      return;
    }
    lastAttemptShown = active() ? run.id : '';
    showDisplaced();
    root.innerHTML = active() ? running() : run?.paperId === paper.id && run.status === 'done' && !forceReady ? results() : hero(paper);
    paintLevel();
    if (active()) {
      bannerSize.observe($('.exam-live-banner'));
      refreshNumbers(); updateSound(); tick();
    }
    else if ($('[data-exam-art]')) updateArt(-1);
  }
  function openCard() {
    if (!active() || !mobilePaper.matches || !run.startedAt) return;
    const sheet = $('.exam-card-sheet'), panel = $('.exam-answer-card');
    if (!sheet || !panel || sheet.open) return;
    sheet.append(panel);
    sheet.showModal();
    sheet.scrollTop=0;
    $('[data-exam-action="open-card"]')?.setAttribute('aria-expanded','true');
    panel.querySelector('[data-exam-action="close-card"]')?.focus({preventScroll:true});
  }
  function closeCard(focusButton = true) {
    const sheet = $('.exam-card-sheet'), slot = $('.exam-aside-slot');
    if (!sheet?.open || !slot) return;
    const panel = sheet.querySelector('.exam-answer-card');
    sheet.close();
    if (panel) slot.append(panel);
    const opener = $('[data-exam-action="open-card"]');
    opener?.setAttribute('aria-expanded','false');
    if (focusButton && mobilePaper.matches) opener?.focus({preventScroll:true});
  }
  function show(id) {
    const latest = readLatest();
    if (latest?.status === 'active') {
      const entering = run?.id !== latest.id || !active();
      run = latest; paper = paperFor(latest.paperId); forceReady = false;
      if(!owns() && recording){stopSound();soundState='other';updateSound();}
      if (entering || soundState === 'idle') soundState = run.startedAt && elapsed() >= paper.audio.duration ? 'ended' : 'other';
      if (!mounted() || lastAttemptShown !== run.id) render();
      updateTimer(); updateLock(); tick();
      return;
    }
    paper = paperFor(id) || paper || paperFor(latest?.paperId) || papers[0];
    run = paper ? resultFor(paper) : null;
    forceReady = false;
    stopSound(); soundState = 'idle';
    updateTimer(); updateLock(); render();
  }
  function begin() {
    if (!paper || active() || attemptStartPending) return;
    if(pending&&!saveFinished(pending)){toast?.('请先保存上一场成绩，以免丢失记录。');return;}
    const existing = readLatest();
    if (existing?.status === 'active') { show(existing.paperId); return; }
    attemptStartPending = true;
    stopPreview();
    // 用一小段等候空间换取开始时真实的毫秒数和音频位置。尚未开考时写入失败可安全退回。
    const ready={id:uniqueId(),paperId:paper.id,status:'active',owner:tabId,choices:paper.questions.map(()=>null),
      cursor:0,flags:paper.questions.map(()=>false),heardTo:0,startedAt:0,endsAt:0,reserve:' '.repeat(48)};
    if(!write(currentKey,ready,true)){
      attemptStartPending=false;
      const notice=$('[data-exam-start-error]');
      if(notice)notice.hidden=false;
      else toast?.('暂时无法保存开考状态，请检查浏览器存储设置。');
      return;
    }
    run=ready;
    unsavedActive=displacedDraft=null;
    warnedStorage=false;
    forceReady = false; lastMark = -1; soundState = 'loading';
    render(); updateTimer(); updateLock();
    openSound(false);
    attemptStartPending = false;
    root.scrollIntoView({block:'start',behavior:'instant'});
  }
  function finish(reason) {
    if (finishing || !active()) return;
    finishing = true;
    const id = run.id;
    const commit = () => {
      if (disposed) return;
      const latest = readLatest();
      if (!latest || latest.id !== id || latest.status !== 'active') { if (mounted()) show(); return; }
      if(reason!=='time'&&latest.owner!==tabId){show();return;}
      run = finishedExam(latest,reason);
      unsavedActive=null;
      paper = paperFor(run.paperId);
      saveFinished(run);
      stopSound(); soundState = 'idle'; forceReady = false;
      updateTimer();
      updateLock();
      if (mounted()) { render(); root.scrollIntoView({block:'start',behavior:'instant'}); }
    };
    if (navigator.locks?.request) {
      navigator.locks.request(currentKey+'.finish',commit).finally(()=>{ finishing = false; });
    } else {
      try { commit(); } finally { finishing = false; }
    }
  }
  function choose(event) {
    const input = event.target;
    if (input.matches('[data-exam-pick]')) { show(input.value); return; }
    if (!owns() || !run.startedAt || !input.matches('[data-exam-choice]')) return;
    if (run.startedAt && !remaining()) { finish('time'); return; }
    const index = Number(input.dataset.examChoice);
    const choice = Number(input.value);
    if (!Number.isInteger(index) || !paper.questions[index]?.options[choice]) return;
    if (!changeAttempt(current => { current.choices[index] = choice; current.cursor = index; })) { show(); return; }
    refreshNumbers();
  }
  function click(event) {
    if (event.target.matches('.exam-card-sheet')) { closeCard(); return; }
    const b = event.target.closest('[data-exam-action]');
    if (!b || !root.contains(b)) return;
    const kind = b.dataset.examAction;
    if(kind==='toggle-sound'){volume.toggle();return;}
    if(kind==='preview'){trySound();return;}
    const index = Number(b.dataset.index);
    if(kind==='save-again'&&pending){
      if(saveFinished(pending)){toast?.('成绩和错题已保存');render();}
      else toast?.('仍然无法完整写入，请检查浏览器存储空间。');
      return;
    }
    if (kind === 'level' && !active()) {
      if (paper.level === b.dataset.level) return;
      const series = papers.filter(p => p.level === b.dataset.level);
      const matching = series.find(p => p.exam.year === paper.exam.year && p.exam.month === paper.exam.month && p.exam.set === paper.exam.set);
      if (matching || series[0]) {
        show((matching || series[0]).id);
        root.querySelector('.exam-level[aria-pressed="true"]')?.focus({preventScroll:true});
      }
      return;
    }
    if (kind === 'track' && !active()) { updateArt(sectionFocus === index ? -1 : index); return; }
    if (kind === 'filter-results') {
      const filter = b.dataset.resultFilter;
      for (const tab of root.querySelectorAll('[data-result-filter]')) tab.setAttribute('aria-pressed',String(tab===b));
      for (const group of root.querySelectorAll('.result-group')) {
        for (const row of group.querySelectorAll('[data-result-state]')) row.hidden = filter !== 'all' && row.dataset.resultState !== filter;
        group.hidden = !group.querySelector('[data-result-state]:not([hidden])');
      }
      const empty = $('.result-empty');
      empty.hidden = Boolean(root.querySelector('.result-group:not([hidden])'));
      empty.textContent = empty.hidden ? '' : `本卷没有${statusText[filter]}的题。`;
      return;
    }
    if (kind === 'start') { begin(); return; }
    if (kind === 'previous') { run = resultFor(paper); forceReady = false; render(); return; }
    if (kind === 'prepare') { forceReady = true; render(); root.scrollIntoView({block:'start',behavior:'instant'}); return; }
    if (kind === 'review' && !active() && paper?.questions[index]) { onReview?.(paper,index,run.choices.slice(),run.id); return; }
    if (!active()) return;
    if (run.startedAt && !remaining()) { finish('time'); return; }
    if (kind === 'resume') { takeSound(); return; }
    if (!owns()&&!['open-card','close-card','jump'].includes(kind))return;
    if (kind === 'open-card') { openCard(); return; }
    if (kind === 'close-card') { closeCard(); return; }
    if (kind === 'flag' && paper.questions[index]) {
      changeAttempt(current => {
        current.flags ??= paper.questions.map(()=>false);
        current.flags[index] = !current.flags[index]; current.cursor = index;
      });
      refreshNumbers(); return;
    }
    if (kind === 'cancel-load' && !run.startedAt) {
      const latest = readLatest();
      if (latest?.startedAt || latest?.id !== run.id || latest?.status !== 'active'||latest.owner!==tabId) { show(); return; }
      if(!write(currentKey,{id:latest.id,paperId:latest.paperId,choices:latest.choices,status:'cancelled'},true)&&!unsavedActive){toast?.('无法记录取消，请检查存储后重试。');return;}
      unsavedActive=null;
      stopSound(); run = resultFor(paper);
      soundState = 'idle'; forceReady = true; updateTimer(); updateLock(); render(); return;
    }
    if (kind === 'jump' && paper.questions[index]) {
      closeCard(false);
      changeAttempt(current => { current.cursor = index; }); refreshNumbers();
      const entry = $(`[data-exam-question="${index}"]`);
      entry?.focus({preventScroll:true}); entry?.scrollIntoView({block:'start',behavior:'instant'}); return;
    }
    const modal = $('.exam-dialog');
    if (kind === 'dismiss') { modal.close(); if (reopenCard) openCard(); reopenCard = false; return; }
    if (kind === 'confirm') { modal.close(); reopenCard = false; finish('manual'); return; }
    if (kind === 'submit') {
      if (!run.startedAt) return;
      reopenCard = !!$('.exam-card-sheet[open]');
      if (reopenCard) closeCard(false);
      const blank = run.choices.filter(c => c === null).length;
      const flags = run.flags?.filter(Boolean).length || 0;
      $('[data-exam-confirm-copy]').textContent = (blank ? `还有 ${blank} 题未作答。交卷会结束本次考试，这些题将按未答计入复盘。` : '所有题目都已作答。交卷会结束本次考试，并显示成绩与逐题解析。') + (flags ? ` 你还标记了 ${flags} 道待检查的题。` : '');
      if (!modal.open) { modal.showModal(); modal.querySelector('button')?.focus(); }
    }
  }
  function external(event) {
    if ((event.key !== currentKey&&event.key!==null&&event.key!==resultKey(run?.paperId)) || disposed) return;
    const previous = run;
    const latest = readLatest();
    if (!latest) {
      if(previous?.status==='active'){
        stopSound();run=null;forceReady=true;soundState='idle';
        updateTimer();updateLock();
        if(mounted())render();
      }
      return;
    }
    if (latest.status === 'active') {
      run = latest; paper = paperFor(run.paperId); forceReady = false;
      if (!owns()) {
        stopSound(); soundState='other';
        $('.exam-dialog[open]')?.close();
        closeCard(false);
      }
      if (mounted()) {
        if (previous?.id !== run.id || !lastAttemptShown) render();
        else {
          root.querySelectorAll('[data-exam-choice]').forEach(input => { input.checked = run.choices[Number(input.dataset.examChoice)] === Number(input.value); });
          refreshNumbers(); updateSound();
        }
      }
      updateTimer(); updateLock(); tick();
    } else if (previous?.id === latest.id && previous?.status === 'active') {
      stopSound(); run = latest.status === 'done' ? latest : resultFor(paper); forceReady = latest.status !== 'done'; soundState = 'idle';
      updateTimer(); updateLock();
      if (mounted()) render();
    }
  }
  function visibility() {
    if(document.hidden)stopPreview();
    if(!document.hidden)external({key:currentKey});
    if (!active()) return;
    if (document.hidden) rememberAudio();
    else { tick(); if (active() && recording && !recording.paused) refreshPosition(); }
  }
  function cancelDialog(event) {
    if (event.target.matches('.exam-card-sheet')) { event.preventDefault(); closeCard(); }
    else if (event.target.matches('.exam-dialog') && reopenCard) {
      event.preventDefault(); event.target.close(); reopenCard = false; openCard();
    }
  }
  function adaptSheet() {
    // 旋转到桌面宽度后，答题卡由弹层回到右侧。不能把键盘焦点留在已隐藏的开关上。
    if(!mobilePaper.matches && $('.exam-card-sheet[open]')){
      closeCard(false);
      $('.exam-number[aria-current="true"]')?.focus({preventScroll:true});
    }else if(mobilePaper.matches && $('.exam-aside-slot')?.contains(document.activeElement)){
      $('[data-exam-action="open-card"]')?.focus({preventScroll:true});
    }
  }
  root.addEventListener('click',click);
  root.addEventListener('input',changeLevel);
  window.addEventListener('pagehide',stopPreview);
  document.addEventListener('tingye-room-visibility',stopPreview);
  root.addEventListener('change',choose);
  root.addEventListener('cancel',cancelDialog,true);
  restorePending();
  mobilePaper.addEventListener('change',adaptSheet);
  window.addEventListener('storage',external);
  window.addEventListener('pagehide',rememberAudio);
  window.addEventListener('pageshow',visibility);
  document.addEventListener('visibilitychange',visibility);
  if (active()) { soundState = 'other'; updateTimer(); queueMicrotask(() => { if (!disposed) { updateLock(); tick(); } }); }
  return {show,active,resultFor,stopPreview,dispose() {
    bannerSize.disconnect();
    stopPreview();unsubscribeVolume();
    root.removeEventListener('input',changeLevel);
    window.removeEventListener('pagehide',stopPreview);
    document.removeEventListener('tingye-room-visibility',stopPreview);
    closeCard(false);
    rememberAudio(); disposed = true; stopSound(); clearInterval(timerId);
    root.removeEventListener('click',click); root.removeEventListener('change',choose);
    root.removeEventListener('cancel',cancelDialog,true); mobilePaper.removeEventListener('change',adaptSheet);
    window.removeEventListener('storage',external); window.removeEventListener('pagehide',rememberAudio);
    window.removeEventListener('pageshow',visibility);
    document.removeEventListener('visibilitychange',visibility);
  }};
}
