import { icon } from './icons.js';
import { wordHints, containsTerm, getLexicon, nearbyPhrases } from './lexicon.mjs';
import { excerptControls, excerptPlayer } from './word-excerpt.js';
import {lineNotes} from './line-note.js';
import { AudioDesk, drawWave, formatTime } from './player.js';
import {createAudioLevel, soundKey} from './audio-level.mjs';
import { followWords, transcriptWords } from './word-follow.js';
import { bindTranscriptTools } from './transcript-tools.js';
import { installListeningCaptions } from './listening-captions.js';
import { accessContext, phoneConnection } from './phone.js';
import { showPapers, leavePapers, paperMistakes } from './papers.js';
import { listPapers, reviewOutline } from './catalog.mjs';
import { materialStart } from './listening-index.mjs';
import { listeningProgress, playTime, projectUnit, resumedLesson, sourceIndex, unitTitle, windowsOf } from './study-units.mjs';
import { gradeReview, reviewAfterExam } from './review-schedule.mjs';
import { studySketch } from './paper-art.js';
import { studyRoomEnabled, studyRoomUrl, listeningContext } from './study-room.js';
import { materialName, materialRange } from './exam-sections.mjs';
import { answerFrom, checkedAnswer, draftOf, validListeningChoice } from './listening-history.mjs';
import { paperTutorView } from './paper-tutor-view.js';

const $ = (id) => document.getElementById(id);
import {escapeHtml as escape} from './html.js';
const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const routes = {papers:'历年真题', exam:'听力模考', studio:'原文精听', bank:'听力专项', skills:'读写专项', progress:'学习记录', mistakes:'错题本', vocab:'生词本'};
const openLessonsOnly = document.documentElement.dataset.publicEdition === 'open';
const navNames = openLessonsOnly ? {bank:routes.bank, studio:routes.studio, progress:routes.progress, mistakes:routes.mistakes, vocab:routes.vocab} : routes;
// 自选文件是听力、读写专项的子页，不为它占用第二个常驻导航位置。
const filePage=()=>route==='local'||route==='reader';
let localPage;
function releaseLocal(){
  localPage?.abort();
  localPage=null;
}
async function mountLocal(){
  if(localPage)return;
  localPage=new AbortController();
  const {signal}=localPage,root=$('other-view');
  const reader=route==='reader',home=reader&&!openLessonsOnly?'skills':'bank';
  const current=()=>filePage()&&!examLocked&&!signal.aborted;
  const lookup=term=>{if(current())wordDialog(term,null,null,null,null,true);};
  root.innerHTML='<p role="status">正在打开本地'+(reader?'精读':'精听')+'…</p>';
  try{
    if(reader){
      const {mountLocalReader}=await import('./local-reader.js');
      if(current())await mountLocalReader({root,signal,toast,lookup,back:()=>navigate(home)});
      return;
    }
    const {mountLocalListening}=await import('./local-listening.js');
    if(!current())return;
    await mountLocalListening({root,signal,volume,toast,lookup,back:()=>navigate(home)});
  }catch{
    if(!current())return;
    releaseLocal();
    root.innerHTML=emptyState('studio','本地'+(reader?'精读':'精听')+'未载入','请刷新后再试。','<a class="local-link" href="#'+home+'">返回'+routes[home]+'</a>');
  }
}
let skillPage;
function leaveSkills(){
  skillPage?.abort();
  skillPage=null;
}
async function showSkills(raw){
  leaveSkills();
  const controller=skillPage=new AbortController();
  const root=$('other-view'),signal=controller.signal;
  const active=()=>!signal.aborted&&!examLocked&&route==='skills';
  const match=/^skills\/(cet[46]-\d{4}-\d{2}-[123])\/(cloze|match|read1|read2|writing|translation)$/.exec(raw);
  root.innerHTML='<p role="status">正在打开读写专项…</p>';
  const back=()=>navigate('skills');
  try{
    if(match){
      const [,id,part]=match;
      const [module,response]=await Promise.all([import('./skill-attempt.js'),fetch('/api/papers/'+id,{signal})]);
      if(!response.ok)throw Error();
      const paper=await response.json();
      if(!active())return;
      if(paper.id!==id)throw Error();
      await module.mountSkillAttempt({root,signal,paper,part,toast,back,
        wordLookup:(term,context,title,current)=>{if(active())wordDialog(term,null,null,{context,title,current:()=>active()&&(!current||current())});}});
    }else{
      const {showSkillCatalog}=await import('./skill-catalog.js');
      if(active())await showSkillCatalog({root,signal,toast,mode:raw.split('/')[1]});
    }
  }catch{
    if(!active())return;
    root.innerHTML=emptyState('file','专项练习暂时未载入','已有作答保存在当前浏览器。','<button type="button" class="outline">重试</button>'+(match?'<a href="#skills">返回专项</a>':''));
    root.querySelector('button').onclick=()=>showSkills(raw);
  }
}
const phoneLayout = matchMedia('(max-width:760px)');
const studyTools = $('study-tools');
const storageKey = soundKey;
const isRecord=value=>Boolean(value)&&typeof value==='object'&&!Array.isArray(value);
function normalizeStudyState(value) {
  const state = isRecord(value) ? value : {};
  for (const key of ['lessons','words','prefs']) {
    if (!isRecord(state[key])) state[key] = {};
  }
  return state;
}
function parseStudy(raw) {
  if(raw===null)return normalizeStudyState(null);
  try {
    const value=JSON.parse(raw);
    return isRecord(value)?normalizeStudyState(value):null;
  } catch { return null; }
}
let savedRaw=null;
try { savedRaw=localStorage.getItem(storageKey); } catch { /* 浏览器禁用储存时仍可做题。 */ }
let saved=parseStudy(savedRaw);
let parseStudyValid=Boolean(saved);
saved ??= normalizeStudyState(null);
let saveTimer, storageWarning = false, toastTimer;
// 极少数旧版记录可能中断在序列化过程中；保留可恢复的原始内容再写入新记录。
function backupInvalid(raw) {
  const badKey=storageKey+'.unreadable';
  const prior=localStorage.getItem(badKey);
  if(prior&&prior!==raw)throw Error('已保留损坏记录');
  if(!prior)localStorage.setItem(badKey,raw);
}
function mergeStudyChanges(before, here, other) {
  if (JSON.stringify(before) === JSON.stringify(here)) return other;
  if (!here || typeof here!=='object' || Array.isArray(here)) return here;
  const result = other && typeof other==='object' && !Array.isArray(other) ? {...other} : {};
  for (const key of new Set([...Object.keys(before || {}),...Object.keys(here)])) {
    if (['__proto__','constructor','prototype'].includes(key)) continue;
    if (!Object.hasOwn(here,key)) delete result[key];
    else if (JSON.stringify(before?.[key])!==JSON.stringify(here[key]))
      result[key] = mergeStudyChanges(before?.[key],here[key],result[key]);
  }
  return result;
}
function persist(immediate = false) {
  clearTimeout(saveTimer);
  const write = () => {
    try {
      const raw=localStorage.getItem(storageKey);
      // 只有其他标签改过记录才需要三方合并；损坏的历史 JSON 不应阻止下一次保存。
      if (raw!==savedRaw) {
        const other=parseStudy(raw);
        if(other) {
          saved=mergeStudyChanges(parseStudy(savedRaw)||{},saved,other);
          volume.sync(saved.prefs);
        }
        else backupInvalid(raw);
      } else if(raw!==null && !parseStudyValid) {
        backupInvalid(raw);
      }
      const next=JSON.stringify(saved);
      if (next!==raw) localStorage.setItem(storageKey,next);
      savedRaw=next;
      parseStudyValid=true;
      storageWarning=false;
      return true;
    }
    catch { if (!storageWarning) toast('当前浏览器无法保存记录，本次仍可继续练习。'); storageWarning = true; return false; }
  };
  if (immediate) return write();
  saveTimer = setTimeout(write, 180);
}
function toast(msg) {
  $('toast').textContent = msg;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3000);
}
function button(act, label, symbol, cls = 'outline', attr = '') {
  return `<button type="button" class="${cls}" data-act="${act}" ${attr}>${symbol ? icon(symbol) : ''}${escape(label)}</button>`;
}
function iconButton(act, label, symbol, attr = '') {
  return `<button type="button" class="small-square" data-act="${act}" aria-label="${escape(label)}" title="${escape(label)}" ${attr}>${icon(symbol)}</button>`;
}
function emptyState(symbol, heading, detail, action = '') {
  const drawing=studySketch(symbol);
  return `<div class="empty">${drawing||'<span class="empty-icon">'+icon(symbol,25)+'</span>'}<h3>${escape(heading)}</h3><p>${escape(detail)}</p>${action}</div>`;
}
function sourceLink(url) {
  try { const u = new URL(url); return ['https:','http:'].includes(u.protocol) ? escape(u.href) : ''; } catch { return ''; }
}
const norm = (term) => String(term).trim().toLocaleLowerCase('en');
const audio = $('audio');
const volume=createAudioLevel(parseStudyValid?saved.prefs:{muted:true},prefs=>{
  Object.assign(saved.prefs,prefs);
  reflectVolume();
  // 静音之后可能立即打开独立的整卷页，不能等到防抖结束才存储。
  persist(prefs.muted);
});
// 单句循环、跟读或逐句间隔中即使播放器已暂停，也要撤掉自动开始下一句的计时器。
volume.bind(audio,false,{pause:()=>{if(!audio.paused||player.gapTimer)player.toggle();}});
function reflectVolume(){
  const silent=audio.muted||audio.volume===0, control=$('mute');
  control.dataset.icon=silent?'muted':'volume';
  control.innerHTML=icon(control.dataset.icon);
  control.title=silent?'取消静音':'静音';
  control.setAttribute('aria-label',control.title);
  control.setAttribute('aria-pressed',String(silent));
  const level=$('volume-level');
  level.value=String(Math.round(audio.volume*100));
  level.setAttribute('aria-valuetext',(silent?'静音 · ':'')+level.value+'%');
}
audio.addEventListener('volumechange',reflectVolume);
reflectVolume();
const waveWrap=$('wave').parentElement;
$('display-wave').checked=saved.prefs.waveform===true;
waveWrap.classList.toggle('with-wave',$('display-wave').checked);
const dialog = $('dialog');
dialog.setAttribute('aria-labelledby', 'dialog-title');
let library = [], lesson = null, questionIndex = 0, route = '', retry = false, draft = null;
let listeningIndex=[], fullRequest=null, fullRequested=false, selectionVersion=0;
const openedRecordings=new Map();
function fetchLesson(id){
  if(!openedRecordings.has(id)){
    const request=fetch('/api/library/'+encodeURIComponent(id)).then(r=>{
      if(r.status===404){openedRecordings.delete(id);return null;}
      if(!r.ok)throw Error('录音读取失败');
      return r.json();
    });
    openedRecordings.set(id,request);
    request.catch(()=>openedRecordings.delete(id));
  }
  return openedRecordings.get(id);
}
async function paperRecording(id){
  if(!id)return null;
  const entry=await fetchLesson(id+'-full');
  if(!entry&&!library.length&&!listeningIndex.length){
    const r=await fetch('/api/library?view=summary');
    if(r.ok)listeningIndex=await r.json();
  }
  return entry;
}
// 列表只带作答所需字段。点进精听后再取该卷原文，并忽略快速切页留下的旧响应。
async function withLesson(row, use){
  if(!row)return;
  const version=++selectionVersion, from=location.hash;
  try{
    const full=await fetchLesson(row.id);
    if(version!==selectionVersion||from!==location.hash)return;
    if(!full)throw Error('这组录音暂时无法打开');
    use(full);
  }catch(error){if(version===selectionVersion&&from===location.hash)toast(error.message);}
}
let mode = ['en','both','tap','translation','mask','hide'].includes(saved.prefs.mode) ? saved.prefs.mode : 'en';
// 旧版只有「逐词高亮」开关；关闭过的设备继续使用逐句定位。
let highlightStyle = ['word','sentence','background'].includes(saved.prefs.highlightStyle)
  ? saved.prefs.highlightStyle : saved.prefs.wordHighlight === false ? 'sentence' : 'word';
let following = saved.prefs.following !== false;
let reviewFilter='', startWords=false,wordToOpen='', centerVersion=0;
let marked = new Set(), lastSavedClock = -10, dataError = '', loading = true;
let examDesk, requestedPaper, examLocked = false;
let examReview = null;
let listRetryIndex=null;
let retryBaseline=null;
let modalName = '', resumeAI = false, aiKey = '', aiProvider = 'openai', aiModel = 'gpt-4.1-mini';
let device={access:'unknown',canPair:false,aiAvailable:false}, returnToPair=false, coach;
const phone=phoneConnection({
  openModal,isOpen:()=>dialog.open && modalName==='pair',getCredentials:()=>({provider:aiProvider,model:aiModel,key:aiKey}),
  goSettings:()=>{ settings(false); returnToPair=true; }
});
const models = {openai:'gpt-4.1-mini', deepseek:'deepseek-flash'};
const lessonState = (l = lesson) => {
  if (!l) return {};
  // 单个旧题组可能只写入了一半，修复它时仍要保留其他卷的作答。
  if (!isRecord(saved.lessons[l.id])) saved.lessons[l.id]={};
  const value = saved.lessons[l.id];
  for(const key of ['answers','drafts','notes']) if(!isRecord(value[key])) value[key]={};
  return value;
};
const question = () => lesson?.questions[questionIndex];
const paperNo = (q, i) => q.paperNumber ?? q.originalNumber ?? sourceIndex(lesson,i)+1;
const originPaper = (l,rows=library) => l.parentPaperId ? rows.find(p=>p.id===l.parentPaperId) || l : l;
// 目录统计只读答案，不为学生从未打开的几十套卷写入空进度。
const chapterAnswer = (l,q) => answerFrom(saved.lessons,l,q);
function record() {
  const q=question();
  if (!q) return null;
  const current=chapterAnswer(lesson,q);
  if (!retry && examReview?.id===lesson.id && (examReview.standalone==null||examReview.standalone===questionIndex))
    return checkedAnswer(q,{...current,selected:examReview.choices[questionIndex] ?? -1});
  return current;
}
const indexedSentence = (id) => lesson.sentences.findIndex(s => s.id === id);
const choiceProgress = l => listeningProgress(saved.lessons,l);
function wrongs(index=library) {
  const rows = [], seen = new Set();
  for (const l of index) {
    if(!saved.lessons[l.id]?.answers && !saved.lessons[l.parentPaperId]?.answers) continue;
    l.questions.forEach((q, i) => {
      const a=chapterAnswer(l,q);
      if(!Number.isInteger(a?.firstWrong)) return;
      const key=JSON.stringify([originPaper(l,index).id,q.id]);
      if (!seen.has(key)) {
        rows.push({l,q,i,a,done:a.selected === q.answer}); seen.add(key);
      }
    });
  }
  return rows.sort((a,b) => (b.a.at || 0) - (a.a.at || 0));
}

const player = new AudioDesk(audio, {
  range(points) {
    const control = $('ab-loop');
    control.textContent = !points ? '设 A 点' : points.end == null ? '设 B 点' : '结束 A–B';
    control.title = !points ? '在录音当前位置设置片段起点' : points.end == null
      ? '起点 '+formatTime(points.start)+'，在当前位置设置终点'
      : '取消 '+formatTime(points.start)+' 至 '+formatTime(points.end)+' 的循环';
  },
  playing(active) {
    $('play').querySelector('[data-icon]').innerHTML = icon(active ? 'pause' : 'play');
    $('play-label').textContent = active ? '暂停播放' : '播放原声';
    if (!active && lesson && player.lesson === lesson) rememberTime();
  },
  line(index) {
    if (!audio.paused) followQuestion(index);
    const list = $('sentences');
    list.querySelector('.current')?.classList.remove('current');
    const active = list.querySelector(`[data-line="${index}"]`);
    active?.classList.add('current');
    reflectPin(index);
    if (following && !audio.paused && route === 'studio') scrollLine(index);
  },
  clock(time, duration) {
    wordFollow.update();
    // 进度轴仍用原卷时间，原句、AB 区间和证据句始终对应同一个秒数。
    const from=player.lower,to=player.upper||duration||1;
    const seek=$('seek');
    const local=Boolean(lesson?.unit);
    $('elapsed').textContent = formatTime(local?Math.max(0,time-from):time);
    $('duration').textContent = formatTime(local?Math.ceil(to-from):duration);
    seek.min=String(from);seek.max=String(to);seek.value=String(time);
    seek.setAttribute('aria-valuetext', (local?'本篇 '+$('elapsed').textContent+' / '+$('duration').textContent+'，原卷 ':'')+
      formatTime(time)+(local?'':' / '+formatTime(duration)));
    const fraction=to>from?Math.max(0,Math.min(1,(time-from)/(to-from))):0;
    if(saved.prefs.waveform===true) drawWave($('wave'), lesson?.audio.peaks, fraction);
    else waveWrap.style.setProperty('--played',(100*fraction)+'%');
    if (lesson && player.lesson === lesson && !audio.paused && Math.abs(time - lastSavedClock) >= 4) rememberTime();
  },
  // 暂停中拖动或定位也要记住，不能等到关页才猜测这是不是旧位置。
  seeked() { if(audio.paused)rememberTime(); },
  error(msg) {
    $('media-error').textContent = msg; $('media-error').hidden = false;
    document.dispatchEvent(new CustomEvent('tingye:audio-error',{detail:{msg}}));
  }
});
const wordFollow = followWords(audio, player, index => {
  if (route !== 'studio' || mode === 'hide' || highlightStyle === 'sentence' || player.lesson !== lesson) return [];
  return [...document.querySelectorAll(`#sentences [data-line="${index}"] .en, .evidence-btn[data-line="${index}"] [lang=en]`)];
});
let trainingMode='reading', trainingVersion=0, quickLine=null;
const captions=installListeningCaptions({player,getPrefs:()=>saved.prefs});
const trainingModules=new Map();
function trainingLines() {
  // 「听写当前句」是学生明确选择的原句，保留这一句的精确位置。
  if(quickLine!==null)return [quickLine];
  const range=$('training-range').value;
  if(range==='question' || (range==='auto' && (examReview || retry || Number.isInteger(record()?.selected)))) {
    return [...new Set((question()?.evidence||[]).map(indexedSentence).filter(i=>i>=0))].sort((a,b)=>a-b);
  }
  return lesson.sentences.map((_,i)=>i);
}
function leaveTraining() {
  if(trainingMode==='reading') return;
  trainingVersion++;
  trainingMode='reading';
  quickLine=null;
  $('listen-mode').value='reading';
  $('studio').dataset.listenMode='reading';
  document.dispatchEvent(new CustomEvent('tingye:listen-mode',{detail:{mode:'reading'}}));
}
function trainingModule(intensive) {
  const name=intensive?'listening-session':'listening-drills';
  if(!trainingModules.has(name)) {
    // 首次进入某个练习才加载其页面和样式，浏览真题目录时无需下载。
    const link=document.createElement('link');
    link.rel='stylesheet';
    link.href=typeof __TY_ASSETS__==='undefined'?'/'+name+'.css':__TY_ASSETS__[name+'.css'];
    const style=new Promise((resolve,reject)=>{link.onload=resolve;link.onerror=reject;});
    document.head.append(link);
    const module=intensive?import('./listening-session.js'):import('./listening-drills.js');
    const ready=Promise.all([module,style]).then(([m])=>{
      const options={player,host:$(name),getLines:trainingLines};
      if(intensive) return m.installListeningSession({...options,onRateChange:rate=>{
        $('speed').value=String(rate);saved.prefs.speed=String(rate);persist();
      }});
      return m.installListeningDrills(options);
    }).catch(err=>{trainingModules.delete(name);link.remove();throw err;});
    trainingModules.set(name,ready);
  }
  return trainingModules.get(name);
}
async function setTraining(next, single=false) {
  leaveTraining();
  if(next==='reading'||!lesson||route!=='studio'||examLocked)return;
  captions.close();
  if(single && lesson.sentences[player.index])quickLine=player.index;
  if(!trainingLines().length){$('listen-mode').value='reading';toast('本题暂无已对齐的依据句，可在阅读设置中选择整篇原文。');return;}
  const version=++trainingVersion;
  trainingMode=next;
  $('listen-mode').value=next;
  try {
    await trainingModule(next==='intensive');
    // 用户可能在模块加载时换卷、改题或离开，旧请求不能重新拉起播放器。
    if(version!==trainingVersion || route!=='studio')return;
    $('studio').dataset.listenMode=next;
    const lines=trainingLines();
    const index=lines.includes(player.index)?player.index:lines[0];
    document.dispatchEvent(new CustomEvent('tingye:listen-mode',{detail:{mode:next,index,single}}));
  } catch {
    if(version===trainingVersion){leaveTraining();featureUnavailable('练习工具');}
  }
}
$('listen-mode').addEventListener('change',e=>setTraining(e.target.value));
document.addEventListener('tingye:listen-mode-exit',()=>{leaveTraining();$('listen-mode').focus({preventScroll:true});});
const historyKey=()=>'tingye.intensive.v1.ab.'+lesson.id;
function readRangeHistory(){
  try{
    const list=JSON.parse(localStorage.getItem(historyKey()));
    return player.markers(list);
  }catch{return [];}
}
function refreshRangeHistory(){
  const rows=readRangeHistory();
  $('ab-history').replaceChildren(new Option('选择区间',''),...rows.map((r,i)=>new Option(formatTime(r.start)+' – '+formatTime(r.end),String(i))));
  $('ab-history-label').hidden=!rows.length;
}
function rememberRange(range){
  // 普通阅读和单句训练共用原卷区间，以免切模式后找不到刚才标记的片段。
  try{
    const list=JSON.parse(localStorage.getItem(historyKey()));
    localStorage.setItem(historyKey(),JSON.stringify(player.addMarker(list,range)));
  }catch{toast('本次区间保留在播放器，未能写入浏览器。');}
  refreshRangeHistory();
}
$('playback-settings').addEventListener('toggle',()=>{
  if(lesson&&$('playback-settings').open)refreshRangeHistory();
});
$('ab-history').addEventListener('change',e=>{
  if(e.target.value==='')return;
  const range=readRangeHistory()[Number(e.target.value)];
  if(range){player.setLoop(false);player.setRange(range);player.seek(range.start);player.start();settingsLoop();}
});
// 网络中断后同一段录音可以直接重试，只有浏览器确认已经播放才撤下错误提示。
audio.addEventListener('playing',()=>{ $('media-error').hidden=true; });
for (const event of ['playing','pause','waiting','seeking','ended','emptied','error']) {
  audio.addEventListener(event, () => $('player').classList.toggle('is-playing', event === 'playing'));
}
function rememberTime() {
  if (!lesson || player.lesson !== lesson) return;
  const position=player.position;
  if(!Number.isFinite(position)||Math.abs(position-lastSavedClock)<.01)return;
  lastSavedClock=position;
  lessonState().position = position;
  persist();
}
// 材料和原句的定位可能早于路由切换。仅等原文可见时定位一次，不改动自动跟随偏好。
let pendingTranscriptLine=null;
function scrollLine(i) {
  if(!lesson?.sentences[i])return;
  const list = $('sentences'), row = list.querySelector(`[data-line="${i}"]`);
  if (!row || !list.clientHeight || !row.getClientRects().length) {
    pendingTranscriptLine={lesson,i};return;
  }
  pendingTranscriptLine=null;
  const r = row.getBoundingClientRect(), outer = list.getBoundingClientRect();
  if (r.top < outer.top + 3 || r.bottom > outer.bottom - 3)
    list.scrollTop += r.top - outer.top - Math.max(8, Math.min(48,(list.clientHeight - r.height)/2));
}
function positionTranscript() {
  if(route!=='studio'||!lesson)return;
  if(pendingTranscriptLine?.lesson===lesson)scrollLine(pendingTranscriptLine.i);
  else if(following)scrollLine(player.index);
}
function followQuestion(index) {
  // 错题复盘锁定当前题。自由精听只在遇到明确的依据句或题干录音时切题。
  if (!following || route !== 'studio' || !lesson || player.lesson !== lesson || examReview || listRetryIndex!==null || retry || dialog.open || trainingMode!=='reading') return;
  if (draft != null && !record()) return;
  const s = lesson.sentences[index];
  const matches = q => q.evidence.includes(s.id) ||
    (q.promptAudio && q.promptAudio.start >= s.start - .03 && q.promptAudio.start < s.end);
  if (matches(question())) return;
  const next = lesson.questions.findIndex(matches);
  if (next < 0) return;
  questionIndex = next;
  const state = lessonState();
  state.index = sourceIndex(lesson,next); draft = draftOf(state,question());
  renderQuestion();
  $('question-body').scrollTop = 0;
  persist();
}
function showStudySection(id) {
  const showQuestion=id==='question-title';
  $('studio').dataset.pane=showQuestion?'question':'text';
  // 只记本条浏览历史的页签。刷新同一课回到原来的位置，不让另一标签或下一课继承。
  if(phoneLayout.matches&&lesson&&route==='studio'&&location.hash==='#studio'&&!examReview&&!retry){
    history.replaceState({...history.state,tyPane:{lesson:lesson.id,question:showQuestion}},'');
  }
  document.querySelector('[data-act="jump-text"]').setAttribute('aria-pressed',String(!showQuestion));
  document.querySelector('[data-act="jump-question"]').setAttribute('aria-pressed',String(showQuestion));
  if(!showQuestion)positionTranscript();
}
function clearPaperLink(here){
  for(const name of ['paperId','paperAction','reviewQuestion'])here.searchParams.delete(name);
}
// 整卷复盘保留可分享的原题地址。错题本、自由重做只记在本标签页的这条浏览记录中，
// 不把答案写入网址，也不靠其他标签页可以改变的“上次播放”猜试卷或题号。
function rememberReview(){
  if(location.hash!=='#studio'||!lesson)return;
  const here=new URL(location.href),state={...history.state};
  const paper=examReview?.paper,mock=examReview?.mock,book=listRetryIndex!==null;
  if(paper&&!book){
    here.searchParams.set('paperId',paper);here.searchParams.set('paperAction','evidence');
    here.searchParams.set('reviewQuestion',String(questionIndex+1));
  }else clearPaperLink(here);
  if(book||retry||mock)state.tyReview={book,paper,mock,lesson:lesson.id,i:sourceIndex(lesson,questionIndex),q:question().id,redo:retry};
  else delete state.tyReview;
  history.replaceState(state,'',here);
}
function prepareReviewLink(){
  const here=new URL(location.href),query=here.searchParams;
  if(here.hash==='#studio'){
    if(examLocked||examDesk?.active()||examReview||retry||listRetryIndex!==null)return;
    const entry=history.state?.tyReview;
    // 浏览器后退时可能还留有另一课的播放器。先卸下旧内容，等原题核验后再显示。
    if(entry?.book||entry?.mock||entry?.redo&&!entry.paper){
      if(lesson){rememberTime();lesson=null;}
      return;
    }
    const id=query.get('paperId'),n=Number(query.get('reviewQuestion'));
    if(query.get('paperAction')!=='evidence'||!/^cet[46]-\d{4}-\d{2}-[123]$/.test(id)||!Number.isInteger(n)||n<1||n>25)return;
    // 交卷后的回听必须重新经过试卷校验，不能用地址栏中的题号直接读取答案。
    here.hash='papers/'+id+'/listening/'+n;
  }else if(!here.hash.startsWith('#papers/')&&query.has('paperAction'))clearPaperLink(here);
  else return;
  history.replaceState(history.state,'',here);
}
function settingsLoop() {
  $('loop').setAttribute('aria-pressed', String(player.loop));
  $('repeat-options').hidden=!player.loop;
  $('repeat-count').value=String(saved.prefs.repeatCount||0);
  $('repeat-gap').value=String(saved.prefs.repeatGap||0);
  player.configureRepeat(Number($('repeat-count').value),Number($('repeat-gap').value));
}
function updateStudioHeading(){
  if(!lesson)return;
  const setLabel=['','第一套','第二套','第三套'][lesson.exam?.set];
  const recording=setLabel&&!lesson.title.includes(setLabel)?lesson.title+' · '+setLabel:lesson.title;
  // 共享原声的卷别以学生打开的试卷为准；原录音的标题仍保留供核对。
  const shared=examReview?.title&&examReview.paper&&lesson.id!==examReview.paper+'-full';
  const title=$('record-title'),name=lesson.unit?unitTitle(lesson.original,lesson.unit):shared?examReview.title+' · 共用听力':recording;
  if(title.textContent!==name)title.textContent=name;
  if(shared||lesson.unit)title.title=recording;
  else title.removeAttribute('title');
  const context=listRetryIndex!==null?'错题本':retry?'重练':examReview?'复盘':'';
  const counts=choiceProgress(lesson);
  const progress=$('rail-progress');
  progress.textContent=context?context+' · 第 '+paperNo(question(),questionIndex)+' 题':
    (counts.drafts?'已选 '+counts.chosen:'已核对 '+counts.checked)+' / '+lesson.questions.length;
  progress.title=counts.drafts?'已核对 '+counts.checked+' 题，还有 '+counts.drafts+' 题待核对':'';
}
function openLesson(l, index, redo = false) {
  pendingTranscriptLine=null;
  if (!l) return;
  leaveTraining();
  examReview=null;
  listRetryIndex=null;
  transcriptTools.showQuestions(redo);
  const switching = lesson !== l;
  if (switching) {
    captions.close();
    rememberTime();
    audio.pause();
    lesson = l;
    lastSavedClock = -10;
  }
  const state = lessonState();
  saved.lastLesson = l.id;
  // 续听指针和题号共用原卷坐标。丢失偏好时，旧版照样能打开同一题。
  saved.prefs.lastUnit=l.unit?{id:l.id,from:l.unit.from}:null;
  const storedIndex=Number.isInteger(state.index)?state.index-sourceIndex(l,0):0;
  questionIndex = Math.min(l.questions.length - 1, Math.max(0, Number.isInteger(index) ? index : storedIndex));
  state.index = sourceIndex(l,questionIndex);
  retry = redo;
  retryBaseline=redo?JSON.stringify(chapterAnswer(l,question())):null;
  draft = redo ? null : draftOf(state,question());
  if (switching) {
    $('record-collection').textContent = [l.level, l.collection].filter((v,i,a) => v && a.indexOf(v) === i).join(' · ');
    $('record-meta').textContent = [l.type, l.questions.length+' 道题', l.sentences.length+' 句原文'].filter(Boolean).join('  /  ');
    $('media-error').hidden = true;
    renderText();
    const position=Number.isFinite(state.position)?state.position:0;
    const within=l.unit&&position>=l.unit.start&&position<=l.unit.end;
    player.load(l,l.unit&&!within?l.unit.start:position);
    if(l.unit)state.position=player.position;
    lastSavedClock=player.position;
    if(lastSavedClock>0)scrollLine(player.index);
    refreshRangeHistory();
    audio.playbackRate = Number($('speed').value);
    settingsLoop();
    if(phoneLayout.matches){
      const prior=history.state?.tyPane;
      showStudySection(redo||prior?.lesson===l.id&&prior.question?'question-title':'transcript-title');
    }
  }
  renderQuestion();
  renderNav();
  $('record-source').disabled = !l.source;
  persist();
}
function navigate(view) {
  const dest = Object.hasOwn(routes,view)||['local','reader'].includes(view) ? view : 'exam';
  if (location.hash.slice(1) === dest) showRoute();
  else location.hash = dest;
}
function showRoute() {
  if(checkingExam){showExamCheck();return;}
  prepareReviewLink();
  const raw = location.hash.slice(1);
  const previousRoute = route;
  if (route==='papers') leavePapers();
  window.TingAtlas?.close();
  route = raw.startsWith('atlas/')?'vocab':raw.startsWith('papers/') ? 'papers' : raw.startsWith('skills/')?'skills':Object.hasOwn(routes,raw)||['local','reader'].includes(raw) ? raw : 'papers';
  if (openLessonsOnly && !Object.hasOwn(navNames,route)&&!filePage()) route='bank';
  if(previousRoute==='skills'){
    leaveSkills();
    if(dialog.open&&modalName==='custom-word')closeModal();
  }
  if (previousRoute !== route) {
    if(['local','reader'].includes(previousRoute))releaseLocal();
    if(previousRoute==='vocab'){startWords=false;wordToOpen='';}
    if(previousRoute==='mistakes')reviewFilter='';
    centerVersion++;
    if(previousRoute==='exam')examDesk?.stopPreview();
    scheduleUpdate(null);
    if(dialog.open && !['settings','pair','phone-ai'].includes(modalName))closeModal();
    clearTimeout(toastTimer);
    $('toast').hidden = true;
  }
  if(!['papers','vocab','skills'].includes(route)&&!filePage()&&!fullRequested)loadLibrary();
  if ((examLocked || examDesk?.active()) && route !== 'exam') {
    route = 'exam';
    history.replaceState(null,'','#exam');
    toast('模考进行中，交卷后可查看原文和解析。');
  }
  if (route !== 'studio') {leaveTraining();captions.close();$('reading-settings').open=false;$('playback-settings').open=false;studyTools.open=false;player.cancelGap();audio.pause();}
  if(previousRoute==='studio'&&route!=='studio'&&(examReview||retry||listRetryIndex!==null)){
    rememberTime();
    lesson=null;examReview=null;listRetryIndex=null;retryBaseline=null;retry=false;draft=null;
    transcriptTools.showQuestions(false);
  }
  if(route!=='studio')studioError='';
  if(route==='studio'&&!lesson&&library.length&&!studioRequest&&!dataError&&!studioError)prepareStudio();
  const studio = route === 'studio' && Boolean(lesson);
  $('studio').hidden = !studio;
  $('other-view').hidden = studio;
  document.body.dataset.route=route;
  const heading=route==='local'?'本地精听':route==='reader'?'本地精读':routes[route];
  document.title = heading + ' · 听页';
  renderNav();
  const titles = {
    bank: route==='bank'&&library.length ? bankCaption() : '',
    mistakes: '独立重练，答对后在第 1、3、5、7 天再巩固。',
    progress: '当前浏览器的学习进度、成绩和备份。'
  };
  const action = studio ? (!examReview&&listRetryIndex===null&&windowsOf(lesson).length ? button('choose-unit','切换材料','change','outline','aria-label="切换材料或听整卷"') : lesson.exam ? button('go-exam',examReview?.paper?'返回本卷成绩':examReview?.mock?'返回模考成绩':'返回整卷','question') : button('bank','切换题组','change')) :
    route === 'bank' ? '<div class="bank-tools"><button class="quiet" type="button" data-act="sentence-list">'+icon('wave',17)+'原声随身听</button><a class="local-link" href="#local">'+icon('studio',18)+'本地精听</a></div>' :
    route === 'vocab' ? `<div class="word-actions" role="group" aria-label="导入与导出生词" data-word-exports hidden>
      <button type="button" class="quiet" data-wb="import">导入词表</button>
      ${button('export-words','导出 CSV','download','quiet','title="将全部词条导出为 CSV"')}
      <button type="button" class="quiet" data-wb="anki" title="按当前筛选导出到 Anki">${icon('download',17)}导出 Anki</button></div>` : '';
  const hasExamPage = route === 'exam' && library.some(l=>l.exam);
  $('page-title').hidden = studio || hasExamPage || route==='papers'||route==='skills'||filePage();
  $('studio-return').innerHTML = studio ? action : '';
  // 题库沿用页眉插图。生词本把空间留给词条、释义和操作。
  const headerPrint = route === 'bank' ? studySketch(route) : '';
  $('page-title').innerHTML = `<div class="title-row"><div><h1>${heading}</h1>${titles[route] ? '<p>'+escape(titles[route])+'</p>' : ''}</div>${headerPrint}${action}</div>`;
  if (route==='papers') {
    showPapers($('other-view'),raw,{
      volume,lastListening:()=>saved.lastLesson&&saved.lessons[saved.lastLesson],
      findListening:paperRecording,
      hasListening:id=>listeningIndex.some(l=>l.id===id+'-full')||library.some(l=>l.id===id+'-full'),
      openListening:id=>{requestedPaper=id;navigate('exam');},
      reviewListening:reviewPaperAudio,
      wordLookup:(term,context,title,current)=>wordDialog(term,null,null,{context,title,current}),
      updateCounts:refreshCounts
    });
  } else if ((route==='studio'&&!lesson)||(!library.length&&['bank','exam'].includes(route))) {
    const problem=studioError||dataError;
    $('other-view').innerHTML = loading||studioRequest ? '<p role="status">正在读取题库…</p>' : emptyState('studio',problem ? '题库暂时没有载入' : '还没有可用题组',problem || '请检查题库后重新载入。',retryLibrary());
  } else if (route === 'exam') {
    if (hasExamPage) { examDesk?.show(requestedPaper); requestedPaper = undefined; }
    else $('other-view').innerHTML = emptyState('question','当前题库提供专项精听','这里目前开放大学教材的配套练习。完整试卷需要同时具备原卷、整场录音和逐题依据。',button('bank','进入听力题库','bank','primary'));
  } else if (filePage())mountLocal();
  else if(route==='skills')showSkills(raw);
  else if (route === 'bank') renderBank();
  else if (['mistakes','progress','vocab'].includes(route)) renderLearning();
  if (studio) { wordFollow.refresh(); player.tick(false); positionTranscript(); reflectPin(player.index); }
  refreshShelf();
  window.scrollTo(0,0);
}
// 成套错题最多有几千条。只在成绩、订正或跨页导入发生变化时重新扫描，播放与切题不读全量存储。
let cachedMistakes;
function currentMistakes(){return cachedMistakes??=paperMistakes();}
function refreshCounts(){cachedMistakes=undefined;renderNav();}
let gradeIndex, gradePending=false, navMarkup='';
function listeningForNav(){
  if(library.length)return library;
  if(gradeIndex)return gradeIndex;
  if(fullRequest || gradePending || !Object.values(saved.lessons).some(row=>
    Object.values(row?.answers||{}).some(a=>Number.isInteger(a?.firstWrong))))return [];
  // 新用户不发额外请求。直接回到目录或生词本时，也能按错题本同一规则合并分段和整卷。
  gradePending=true;
  fetch('/api/library?view=grading',{signal:AbortSignal.timeout(8000)})
    .then(r=>r.ok?r.json():null).then(rows=>{
      if(!Array.isArray(rows)||!rows.every(l=>Array.isArray(l?.questions)))return;
      gradeIndex=rows;
      if(!library.length)renderNav();
    }).catch(()=>{}).finally(()=>{gradePending=false;});
  return [];
}
function renderNav() {
  const inRoom = document.body.hasAttribute('data-study-open');
  const open = [...wrongs(listeningForNav()),...currentMistakes()].filter(x=>!x.done).length;
  const items = Object.entries(navNames).map(([id,name]) => {
    const count = id === 'mistakes' ? open : id === 'vocab' ? Object.keys(saved.words).length : 0;
    const current = !inRoom && !(id==='papers'&&location.hash.startsWith('#papers/mine')) && (route===id||route==='local'&&id==='bank'||route==='reader'&&id===(openLessonsOnly?'bank':'skills'));
    const symbol={papers:'file',exam:'question',progress:'bookmark',skills:'text'}[id]||id;
    return `<a class="nav-item ${current?'active':''}" href="#${id}" aria-label="${name}${count?' '+count:''}" title="${name}" ${current?'aria-current="page"':''}>${icon(symbol)}<span class="nav-name">${name}</span>${count?'<span class="nav-count">'+count+'</span>':''}</a>`;
  });
  if(studyRoomEnabled) items.push(`<a class="nav-item study-room-nav ${inRoom?'active':''}" href="${studyRoomUrl()}" aria-label="AI 研习室" title="AI 研习室" ${inRoom?'aria-current="page"':''}>${icon('spark')}<span class="nav-name">AI 研习室</span></a>`);
  // 打开研习室仍保留两处学习入口，避免导航顺序和位置跳动。
  if(!examLocked){
    items.splice(items.length-Number(studyRoomEnabled),0,`<a class="nav-item" href="#atlas/" aria-label="图解词汇" title="图解词汇">${icon('language')}<span class="nav-name">图解词汇</span></a>`);
    if(!openLessonsOnly){
      const mine=!inRoom&&location.hash.startsWith('#papers/mine');
      items.splice(1,0,`<a class="nav-item ${mine?'active':''}" href="#papers/mine" aria-label="我的题库" title="我的题库" ${mine?'aria-current="page"':''}>${icon('text')}<span class="nav-name">我的题库</span></a>`);
    }
  }
  if (inRoom) items.push('<div data-study-nav-slot></div>');
  if(!examLocked)items.unshift('<button type="button" class="nav-item find-nav" data-act="quick-find" title="快速查找" aria-label="快速查找" aria-keyshortcuts="Control+k Meta+k">'+icon('search')+
    '<span class="nav-name">快速查找</span><kbd class="nav-name">'+(/Mac|iPhone|iPad/.test(navigator.platform)?'⌘':'Ctrl')+' K</kbd></button>');
  const markup=items.join('');
  if(navMarkup!==markup){
    // 跨窗口同步和切题时保留正在操作的导航项，避免键盘焦点回到页面开头。
    const menus=[$('nav'),$('mobile-navigation').querySelector('nav')];
    const focused=document.activeElement;
    const parent=menus.find(menu=>menu.contains(focused));
    const slot=parent&&[...parent.querySelectorAll('a,button,select')].indexOf(focused);
    navMarkup=markup;
    menus.forEach(menu=>{menu.innerHTML=markup;});
    if (inRoom) document.dispatchEvent(new Event('tingye-nav-rendered'));
    if(parent&&slot>=0)parent.querySelectorAll('a,button,select')[slot]?.focus({preventScroll:true});
  }
  $('rail-progress').hidden = !lesson || route !== 'studio';
  updateStudioHeading();
}
const mobileNavigation=$('mobile-navigation');
document.addEventListener('tingye-room-visibility',renderNav);
$('mobile-menu').addEventListener('click',()=>mobileNavigation.showModal());
mobileNavigation.addEventListener('click',e=>{
  if(e.target.closest('button,a') || e.target===mobileNavigation)mobileNavigation.close();
});
function closeUnusedNavigation(){
  if(mobileNavigation.open && (!phoneLayout.matches || (route!=='studio' && document.documentElement.dataset.look!=='workspace'))) mobileNavigation.close();
}
phoneLayout.addEventListener('change',closeUnusedNavigation);
document.addEventListener('tingye-theme',closeUnusedNavigation);
let renderedLesson, renderedMode;
function transcriptLine(s,i) {
  const zh = typeof s.zh === 'string' ? s.zh.trim() : '';
  // 仅译文遇到缺译的句子仍显示英文。译文按钮与精听按钮互为兄弟，揭示译文不会改变播放位置。
  const english = mode !== 'translation' || !zh ? '<span class="en" lang="en">'+transcriptWords(s.en,escape)+'</span>' : '';
  let subtitle = '', reveal = '';
  if (zh && (mode === 'both' || mode === 'translation')) subtitle='<span class="zh">'+escape(zh)+'</span>';
  else if (!zh && mode === 'translation') subtitle='<span class="translation-note">本句暂无译文</span>';
  else if (zh && (mode === 'tap' || mode === 'mask')) {
    const masked=mode==='mask';
    reveal=`<button type="button" class="translation-toggle" data-act="toggle-translation" aria-expanded="false" aria-controls="translation-${i}" aria-label="显示第${i+1}句译文"><span class="translation-hint">${masked?'揭开译文':'查看译文'}</span><span id="translation-${i}" class="translation-value${masked?' masked':''}" ${masked?'aria-hidden="true"':'hidden'}>${escape(zh)}</span></button>`;
  }
  return `<div class="transcript-line"><button type="button" data-act="sentence" data-line="${i}" title="精听这一句" class="sentence ${i===player.index?'current':''}"><span class="stamp">${formatTime(s.start)}</span><span class="sentence-copy">${english}${subtitle}</span></button>${reveal}</div>`;
}
function renderText() {
  if (!lesson) return;
  $('text-mode').value = mode;
  $('following').setAttribute('aria-pressed', String(following));
  $('highlight-style').value = highlightStyle;
  $('studio').dataset.highlight = highlightStyle;
  $('reading-focus').setAttribute('aria-pressed', String(saved.prefs.readingFocus === true));
  $('sentences').classList.toggle('focus-reading',saved.prefs.readingFocus === true);
  const list = $('sentences');
  // 换题只移动依据标记。原句节点不动，学生的阅读位置、焦点和逐词高亮都能保留。
  if (renderedLesson !== lesson || renderedMode !== mode) {
    const oldScroll = list.scrollTop;
    list.innerHTML = mode === 'hide'
      ? emptyState('hidden','盲听模式','先凭耳朵作答。交卷后可直接回听答案依据。',button('show-text','显示英文原文','eye','soft-button'))
      : lesson.sentences.map((s,i) => transcriptLine(s,i)).join('');
    list.scrollTop = oldScroll;
    const translated = lesson.sentences.filter(s=>typeof s.zh==='string' && s.zh.trim()).length;
    const availability=$('reading-availability');
    const notes=[];
    if (translated < lesson.sentences.length) notes.push(translated ? '部分句子暂无译文。' : '本篇暂无中文译文。');
    if (lesson.sentences.some(s=>!lesson.wordTimings?.[s.id]?.length)) notes.push('缺少逐词时间的句子按整句定位。');
    availability.textContent=notes.join(''); availability.hidden=!notes.length;
    renderedLesson = lesson;
    renderedMode = mode;
  }
  if (mode !== 'hide') {
    for (const row of list.querySelectorAll('.evidence')) {
      if (marked.has(lesson.sentences[Number(row.dataset.line)].id)) continue;
      row.classList.remove('evidence');
      row.querySelector('.evidence-tag')?.remove();
    }
    for (const id of marked) {
      const row = list.children[indexedSentence(id)]?.querySelector('.sentence');
      if (!row) continue;
      let tag = row.querySelector('.evidence-tag');
      if (!tag) {
        tag = document.createElement('span');
        tag.className = 'evidence-tag';
        row.lastElementChild.prepend(tag);
        row.classList.add('evidence');
      }
      tag.textContent = '第 '+paperNo(question(),questionIndex)+' 题依据';
    }
  }
  wordFollow.refresh();
}
function updateMarkers() {
  const a = record();
  marked = !retry && a && Number.isInteger(a.selected) ? new Set(question().evidence) : new Set();
  renderText();
}
function renderQuestion() {
  if (!lesson) return;
  updateStudioHeading();
  const q = question(), a = record(), n = lesson.questions.length;
  const hasAnswer = !retry && Number.isInteger(a?.selected);
  const chosen = hasAnswer ? a.selected : draft;
  // 错题本只加载这一题的订正记录。相邻题可能来自另一轮试卷，不能在这里切成自由精听。
  $('question-nav').innerHTML = listRetryIndex!==null ? (hasAnswer?'':button('back-mistakes','回错题本','left','quiet')) :
    iconButton('prev-q','上一题','left', questionIndex===0?'disabled':'')+
    `<span class="counter">${questionIndex+1} / ${n}</span>`+iconButton('next-q','下一题','right',questionIndex===n-1?'disabled':'');
  const options = q.options.map((option,i)=>{
    const isRight = hasAnswer && i === q.answer, isWrong = hasAnswer && i === chosen && !isRight;
    const cls = isRight?'correct':isWrong?'incorrect':i===chosen?'chosen':'';
    return `<button type="button" data-act="choose" data-option="${i}" class="opt ${cls}" aria-pressed="${i===chosen}" aria-disabled="${hasAnswer}"><span class="letter">${letters[i]}</span><span lang="en">${escape(option)}</span>${isRight?icon('check'):isWrong?icon('close'):''}</button>`;
  }).join('');
  let review = '', actions;
  if (hasAnswer) {
    const right = a.selected === q.answer;
    const evidence = q.evidence.map(id=>{
      const i = indexedSentence(id);
      if (i < 0) return '';
      const s=lesson.sentences[i];
      return `<button type="button" class="evidence-btn" data-act="evidence" data-line="${i}" aria-label="回听依据 ${formatTime(s.start)}"><span class="evidence-time">${icon('play')}${formatTime(s.start)}</span><span lang="en">${escape(s.en)}</span></button>`;
    }).join('');
    const notes = Array.isArray(q.optionNotes) && q.optionNotes.length ? `<details class="option-details"><summary>逐项看选项</summary>${q.optionNotes.map((v,i)=>'<p class="option-note"><b>'+letters[i]+'</b>'+escape(v)+'</p>').join('')}</details>` : '';
    review = `<div class="answer-review"><strong tabindex="-1" class="${right?'':'wrong'}">${right?'答对了':(a.selected<0?'本题漏答':'你选了 '+letters[a.selected])+'，正确答案是 '+letters[q.answer]}</strong><p>${escape(q.explanation)}</p><div class="evidence-buttons">${evidence}</div>${button('listen-context','连听原句上下文','play','quiet')}${notes}</div>`;
    actions = listRetryIndex===questionIndex ? button('back-mistakes','回错题本','right','quiet advance') :
      questionIndex < n-1 ? button('next-q','下一题','right','quiet advance') : examReview ? button('go-exam','回到成绩单','right','quiet advance') : button('summary','本组结果','right','quiet advance');
  } else {
    actions = button('submit','核对答案','check','quiet advance',Number.isInteger(draft)?'':'disabled');
  }
  const printed=paperNo(q,questionIndex);
  const numberLabel=printed===questionIndex+1?'Q'+String(printed).padStart(2,'0'):'原题 '+printed;
  const material = q.material
    ? `<p class="question-material">${materialName(q.material)} <span>${materialRange(q.material)}</span></p>` : '';
  const ask = button('ask-ai','问 AI','spark','quiet question-ai');
  if(hasAnswer&&q.promptAudio?.note)review+='<p class="cue-note">'+escape(q.promptAudio.note)+'</p>';
  $('question-body').innerHTML = `${material}<div class="question-paper"><div class="q-kicker"><b>${escape(numberLabel)}</b>${retry?'错题重做':'单项选择'}${q.promptAudio?button('hear-prompt','听题干','volume','quiet'):''}</div><h3 class="q-prompt" lang="en" tabindex="-1">${escape(q.prompt)}</h3><div class="options" aria-label="备选答案">${options}</div></div><div class="question-help">${ask}</div>${review}`;
  $('question-actions').innerHTML = actions;
  $('question-tools').innerHTML = hasAnswer
    ? (studyRoomEnabled ? `<a class="quiet study-room-review" href="${escape(studyRoomUrl(listeningContext(lesson,questionIndex,letters[a.selected])))}">带到研习室</a>` : '') +
      button('retry-question','重做此题','','quiet')
    : button('hint','定位相关原句','','quiet');
  const roomLink=$('question-tools').querySelector('.study-room-review');
  if (roomLink) {
    roomLink.dataset.studyPart='listening';
    roomLink.addEventListener('tingye:coach',()=>{
      if (roomLink.isConnected && route==='studio' && question()===q && !examLocked) showAI();
    });
  }
  updateMarkers();
}
function revealLine(i, play, {showTag = true, showTranscript = false} = {}) {
  if (i < 0 || !lesson?.sentences[i]) return;
  if (mode === 'hide') mode = 'en';
  if (showTag) marked = new Set(question().evidence);
  renderText();
  player.goLine(i, play);
  if (showTranscript && phoneLayout.matches) showStudySection('transcript-title');
  scrollLine(i);
}
function rewindForRetry(){
  // 从材料开头听，避免把证据句位置提前透露给重做的同学。
  const start=lesson.unit?0:materialStart(lesson,questionIndex);
  player.setLoop(false);settingsLoop();
  player.scrub(lesson.sentences[start].start);scrollLine(start);
}
function pickQuestion(index, redo = false) {
  if (!lesson || index < 0 || index >= lesson.questions.length) return;
  if(listRetryIndex!==null && index!==listRetryIndex)return;
  leaveTraining();
  audio.pause();
  player.segment = null;
  player.setLoop(false); settingsLoop();
  questionIndex = index;
  $('question-body').scrollTop = 0;
  retry = redo;
  retryBaseline=redo?JSON.stringify(chapterAnswer(lesson,question())):null;
  if(redo)transcriptTools.showQuestions(true);
  if(redo&&examReview?.paper&&examReview.standalone==null)capturePaperQuestion(examReview,index+1);
  if(redo||examReview||history.state?.tyReview)rememberReview();
  const state = lessonState();
  state.index = sourceIndex(lesson,index);
  draft = redo ? null : draftOf(state,question());
  renderQuestion();
  if(redo)rewindForRetry();
  if (!redo && record() && Number.isInteger(record().selected)) revealLine(indexedSentence(question().evidence[0]),false);
  focusQuestionText('.q-prompt');
  persist();
}
// 操作按钮在换题后会更新，把键盘焦点和阅读位置一起移到新内容。
function focusQuestionText(selector) {
  if (phoneLayout.matches) showStudySection('question-title');
  const target = $('question-body').querySelector(selector);
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'nearest',behavior:'instant'});
}
let marking=false;
function answerEntry(q,old,selected) {
  const entry={selected,attempts:(old.attempts||0)+1,at:Date.now()};
  if(Number.isInteger(old.firstWrong))entry.firstWrong=old.firstWrong;
  else if(selected!==q.answer)entry.firstWrong=selected;
  if(Number.isInteger(entry.firstWrong)){
    entry.review=gradeReview({part:'listening',done:old.selected===q.answer,review:old.review},letters[selected],letters[q.answer],entry.at).review;
  }
  return entry;
}
// 复盘期间同步另一窗口的词条和笔记，但绝不能把别人刚刚订正的答案当成本次重做的起点。
function writeLessonCorrection(q,selected){
  if(!persist(true))throw Error('storage');
  const previous=chapterAnswer(lesson,q);
  if(JSON.stringify(previous)!==retryBaseline)throw Error('changed');
  const target=lessonState(originPaper(lesson)),before=target.answers;
  target.answers={...before,[q.id]:answerEntry(q,previous||{},selected)};
  if(!persist(true)){
    target.answers=before;
    throw Error('storage');
  }
  return true;
}
async function submit() {
  const q=question();
  if(marking||!Number.isInteger(draft)||!q?.options[draft]||(!retry&&Number.isInteger(record()?.selected)))return;
  const selected=draft,original=examReview,old=record()||{},index=questionIndex;
  if(retry){
    const lockName=original?.paper?'tingye.paper.'+original.paper+'.attempt':storageKey;
    const current=()=>route==='studio'&&!examLocked&&retry&&q===question()&&original===examReview&&selected===draft;
    marking=true;
    try{
      const write=()=>{
        if(!current())return false;
        if(original?.mock&&examDesk?.resultFor(lesson)?.id!==original.mock)throw Error('changed');
        if(!original?.paper)return writeLessonCorrection(q,selected);
        const id='tingye.correction.'+original.paper+'.listening.'+(index+1);
        const raw=localStorage.getItem(id);
        if(original.sourceKey!==id || raw!==original.snapshot ||
          localStorage.getItem('tingye.paper.'+original.paper+'.attempt')!==original.phaseRaw)throw Error('changed');
        // 正确作答后主动重练也可能首次失误。不能把原来的正确选项记成“首次误选”。
        const previous=original.choices[index];
        const stored=raw?JSON.parse(raw):{paper:original.paper,part:'listening',n:index+1,
          title:original.title||lesson.title,done:false,first:letters[previous===q.answer?selected:previous]||''};
        if(stored.part!=='listening'||stored.paper!==original.paper||stored.n!==index+1)throw Error('changed');
        if(raw||selected!==q.answer){
          const updated=JSON.stringify(gradeReview(stored,letters[selected],letters[q.answer]));
          localStorage.setItem(id,updated);
          cachedMistakes=undefined;
          if(original.sourceKey===id)original.snapshot=updated;
        }
        return true;
      };
      const ok=navigator.locks?await navigator.locks.request(lockName,{ifAvailable:true},lock=>lock?write():'busy'):write();
      if(!ok||!current())return;
      if(ok==='busy'){toast('另一页正在保存，请稍后重新核对。');return;}
      if(original)original.choices[index]=selected;
    }catch(error){
      toast(error.message==='changed'?'这道题在别处更新了，请从错题本重新打开。':'订正还没有保存，请检查浏览器存储后重试。');
      return;
    }finally{marking=false;}
  }else{
    lessonState(originPaper(lesson)).answers[q.id]=answerEntry(q,old,selected);
    delete lessonState().drafts[q.id];
  }
  retry=false;draft=null;retryBaseline=null;
  if(history.state?.tyReview)rememberReview();
  renderQuestion();renderNav();
  revealLine(indexedSentence(q.evidence[0]),false);
  focusQuestionText('.answer-review strong');
  rememberTime();
  persist(true);
}
function choose(i) {
  if (marking || !lesson || (!retry && Number.isInteger(record()?.selected)) || !question().options[i]) return;
  draft = i;
  if (!retry) lessonState().drafts[question().id] = i;
  updateStudioHeading();
  for (const b of $('question-body').querySelectorAll('[data-option]')) {
    const active = Number(b.dataset.option) === i;
    b.classList.toggle('chosen',active);
    b.setAttribute('aria-pressed',String(active));
  }
  $('question-actions').querySelector('[data-act="submit"]').disabled = false;
  persist();
}

function bankCaption(){
  const exams=library.filter(l=>l.exam);
  const extras=library.length-exams.length;
  if(!exams.length)return extras+' 组原声 · '+library.reduce((n,l)=>n+l.questions.length,0)+' 道题';
  const parts=exams.reduce((n,l)=>n+windowsOf(l).length,0);
  return [exams.length+' 套听力',parts&&parts+' 篇材料',extras&&extras+' 组短练'].filter(Boolean).join(' · ');
}
function startListeningUnit(full,index,resume=false){
  const pointed=Number.isInteger(index);
  if(pointed&&!full.questions[index])return;
  const piece=pointed?projectUnit(full,index):null;
  const target=piece||(!pointed&&resume?resumedLesson(full,saved):full);
  const old=saved.lessons[full.id];
  const at=pointed?index-sourceIndex(target,0):undefined;
  const continuing=Boolean(piece&&resume&&old?.index===index&&old?.position>=piece.unit.start&&old.position<=piece.unit.end);
  openLesson(target,at);
  navigate('studio');
  if(pointed&&!continuing){
    const first=piece?0:materialStart(full,index);
    player.setLoop(false);settingsLoop();
    showStudySection('transcript-title');
    player.scrub(target.sentences[first].start);
    rememberTime();
    scrollLine(first);
  }
}
function openListeningUnit(l,index,resume=!Number.isInteger(index)){
  withLesson(l,full=>{
    if(!['bank','exam','progress'].includes(route)||examLocked||examDesk?.active())return;
    startListeningUnit(full,index,resume);
  });
}
function chooseUnit(){
  if(!lesson?.exam||examReview||listRetryIndex!==null||examLocked)return;
  const full=lesson.original||lesson;
  const parts=windowsOf(full);
  const options=parts.map(part=>{
    const label=unitTitle(full,part);
    const current=lesson.unit?.from===part.from;
    const state=listeningProgress(saved.lessons,full,part);
    const status=state.checked===state.total?'已完成':state.chosen?'已选 '+state.chosen+' / '+state.total:state.total+' 题';
    return '<button type="button" class="unit-option" data-act="switch-unit" data-index="'+(part.from-1)+'"'+(current?' aria-current="true"':'')+'>'+
      '<span>'+escape(label)+'</span><small>'+escape(status)+' · '+formatTime(Math.ceil(playTime(part)))+'</small></button>';
  }).join('');
  openModal('units','切换材料','<p class="dialog-copy">'+escape(full.title)+'</p><div class="unit-options">'+options+
    '</div><div class="dialog-actions">'+button('bank','听力专项','','quiet')+button('go-exam','整卷模考','','outline')+
    (lesson.unit?button('switch-unit','听整卷','studio','primary'):'')+'</div>');
}
function switchUnit(index){
  if(!lesson?.exam||examReview||listRetryIndex!==null||examLocked||!dialog.open||!['units','summary'].includes(modalName))return;
  if(index!==null&&(!Number.isInteger(index)||!lesson.exam||!windowsOf(lesson).some(u=>u.from-1===index)))return;
  const full=lesson.original||lesson;
  closeModal();
  if(retry){retry=false;rememberReview();}
  if(index===null){
    const current=sourceIndex(lesson,questionIndex);
    openLesson(full,current);
    showRoute();scrollLine(player.index);
  }else startListeningUnit(full,index);
}
// 异步载入只在专项页发生，遇到旧版本分包失效时仍能保留本地进度。
let bankRequest=0;
async function renderBank(){
  const host=$('other-view'),version=++bankRequest;
  host.innerHTML='<p role="status">正在准备听力专项…</p>';
  const bank=await import('./listening-bank.js').catch(()=>null);
  if(version!==bankRequest||route!=='bank'||examLocked)return;
  if(!bank){
    host.innerHTML=emptyState('bank','专项题库没有载入','请检查网络，或在联网后重新加载。',button('reload-page','重新加载','repeat','primary'));
    return;
  }
  bank.showBank(host,{library,saved,emptyState,button});
}
const featuredLessons = ['cet4-2020-12-1-n1', 'cet4-2020-12-1-n2', 'ubc-bank-email'];
function refreshShelf() {
  const shelf=$('practice-shelf');
  const show=route==='exam' && !examLocked && Boolean($('other-view').querySelector('[data-exam-phase="ready"]'));
  shelf.hidden=!show;
  if (!show) return;
  const picks=featuredLessons.map(id=>library.find(l=>l.id===id)).filter(Boolean);
  for (const l of library.filter(l=>!l.exam && !picks.includes(l))) { if (picks.length<3) picks.push(l); }
  const ids=picks.map(l=>l.id).join(',');
  if (shelf.dataset.items===ids) return;
  shelf.dataset.items=ids;
  shelf.innerHTML=`<div class="shelf-heading"><h2>原声精听</h2>${button('bank','全部题组','bank','quiet')}</div><div class="shelf-rows">${picks.map(l=>{
    return `<button class="shelf-item" data-act="open-lesson" data-lesson="${escape(l.id)}" type="button"><span class="shelf-copy"><small>${escape(l.type)} · ${l.questions.length} 题</small><strong>${escape(l.title)}</strong><span>${escape(l.subtitle || l.collection)}</span></span><span class="shelf-play">${icon('play',13)}</span></button>`;
  }).join('')}</div>`;
}
// 学习中心与错题本共用实时索引。目录取不到时仍可整理本机生词、已保存的错题和备份。
let center,reviewList,joinReviewRows,wordbook;
function bindLearning(pages){
  // 暂停在词卡上的滚动位置、筛选与快捷键监听都属于当前标签页，切回时复用，避免重复绑定。
  if(wordbook)return;
  joinReviewRows=pages.joinReviewRows;
  center=pages.createLearningCenter({
    scheduleUpdate,
    root:$('other-view'),dialog,openModal,closeModal,toast,flush:()=>persist(true),
    visible:()=>route==='progress',
    go:target=>{
      if(target==='open'||target==='due'||target.startsWith('open:')){reviewFilter=target;navigate('mistakes');}
      else if(target==='words'){startWords=true;navigate('vocab');}
      else if(target.startsWith('listen:')){
        const [,key,index]=target.split(':');
        const row=library.find(l=>encodeURIComponent(l.id)===key);
        if(row)openListeningUnit(row,index==null?undefined:Number(index));
      }
      else if(target==='starter'){
        const sample=library.find(l=>l.id==='cet4-2020-12-1-n1')||library.find(l=>!l.exam)||library[0];
        withLesson(sample,l=>{openLesson(l);navigate('studio');});
      }else navigate(target==='resume'?'studio':target);
    },
    reload:()=>{
      // 合并后换掉旧的内存基线，避免页面离开时的自动保存把导入记录覆盖回去。
      savedRaw=localStorage.getItem(storageKey);
      saved=parseStudy(savedRaw)||normalizeStudyState(null);
      parseStudyValid=true;
      // 备份中可能含刚刚打开过但没播放的课。下次进精听时，从导入后的题号和时间重建播放器。
      if(route!=='studio'){lesson=null;examReview=null;listRetryIndex=null;}
      refreshCounts();
      if(route==='progress')renderLearning();
    }
  });
  reviewList=pages.createReviewList({
    scheduleUpdate,
    print:async(rows,opener)=>{
      if(opener.disabled)return;
      opener.disabled=true;
      try{
        const tool=await import('./retry-print.js');
        if(route==='mistakes'&&!examLocked&&opener.isConnected)await tool.openRetryPrint(rows,{opener});
      }catch{
        if(route==='mistakes'&&!examLocked&&opener.isConnected)featureUnavailable('重练卷');
      }finally{opener.disabled=false;}
    },
    root:$('other-view'),begin:beginCorrection,
    empty:(heading,copy,action)=>emptyState('mistakes',heading,copy,action||(openLessonsOnly?
      button('bank','去听力专项','studio','primary'):button('go-exam','去听力模考','question','primary')))
  });
  wordbook=pages.createWordbook({
    scheduleUpdate,
    root:$('other-view'),dialog,openModal,closeModal,toast,words:()=>saved.words,
    commit:commitWord,commitBatch:commitWordBatch,isVisible:()=>route==='vocab',searchExamples,
    canLocate:w=>Boolean(w.reading?.text)||w.lineId!=null&&w.lineId!==''&&Boolean(w.lessonId),
    example:async w=>{
      if(w.reading?.text)return {text:w.reading.text};
      const source=await fetchLesson(w.lessonId);
      const line=source?.sentences.find(s=>String(s.id)===String(w.lineId));
      if(!line)return null;
      const result={text:line.en};
      // 收藏记录只提供索引。地址和时间必须重新从题库取，避免外来备份指定音频地址。
      if(source.audio?.src&&line.start>=0&&line.end>line.start){
        result.replay=(btn,notice)=>{
          const enabled=()=>btn.isConnected&&route==='vocab'&&dialog.open&&dialog.dataset.kind==='word-review'&&!examLocked;
          if(!enabled())return;
          const clips=excerptPlayer({audio,player,enabled});
          stopExcerpt=clips.close;
          btn.onclick=()=>clips.play({btn,notice,source:source.audio.src,from:line.start,to:line.end});
        };
      }
      return result;
    },
    origin:async w=>{
      if(w.reading?.text){
        wordDialog(w.term,null,null,{context:w.reading,title:w.lessonTitle,current:()=>route==='vocab'});
        return;
      }
      await loadLibrary();
      if(route!=='vocab')return;
      const row=library.find(l=>l.id===w.lessonId);
      if(!row){toast('这个词的原录音不在当前题库里。');return;}
      withLesson(row,full=>{
        const i=full.sentences.findIndex(s=>String(s.id)===String(w.lineId));
        if(i<0){toast('暂时找不到对应原句。');return;}
        openLesson(full);navigate('studio');marked=new Set();
        revealLine(i,false,{showTag:false,showTranscript:true});
      });
    }
  });
}
async function renderLearning(){
  const stage=route,version=++centerVersion;
  const host=$('other-view');
  if(!['mistakes','progress','vocab'].includes(stage)||examLocked)return;
  if(!wordbook){
    host.innerHTML='<p role="status">正在打开'+routes[stage]+'…</p>';
    let pages;
    try{pages=await import('./learning-pages.js');}
    catch{
      // 浏览器可能记住失败的模块地址。重新读入入口页时才会拿到当前版本的全部分包。
      if(version===centerVersion&&stage===route&&!examLocked){
        host.innerHTML=emptyState('progress','页面暂时没有载入','请检查网络后重新加载。已保存的学习记录会保留。',
          button('reload-page','重新加载','repeat','primary'));
      }
      return;
    }
    if(version!==centerVersion||stage!==route||examLocked)return;
    bindLearning(pages);
  }
  if(stage==='vocab'){
    wordbook.show();
    if(location.hash.startsWith('#atlas/')){
      const ids=location.hash.slice(7);
      history.replaceState(null,'','#vocab');
      openAtlas({ids});
    }
    if(wordToOpen){const word=wordToOpen;wordToOpen='';wordbook.find(word);}
    else if(startWords){const spell=startWords==='spell';startWords=false;wordbook.review(spell);}
    return;
  }
  if(loading){host.innerHTML='<p role="status">正在整理学习记录…</p>';return;}
  let catalog=[],warning=dataError,outlines={};
  if(!openLessonsOnly){
    try{catalog=await listPapers();}catch{warning='未能载入真题目录，部分学习记录可能未显示。';}
    let needed=currentMistakes().some(r=>r.part==='reading');
    if(!needed&&stage==='progress'){
      try{needed=catalog.some(row=>localStorage.getItem('tingye.paper.'+row.id+'.attempt')?.includes('"result"'));}catch{}
    }
    if(needed)try{outlines=await reviewOutline();}
    catch{warning='题型索引暂未载入，成绩和独立重练仍然可用。';}
  }
  if(stage!==route||version!==centerVersion)return;
  const rows=joinReviewRows(currentMistakes(),wrongs(),library,catalog,outlines);
  if(stage==='progress')center.show({catalog,rows,library,saved,error:warning,outlines});
  else{
    reviewList.show(rows,reviewFilter);reviewFilter='';
    if(warning){
      const note=document.createElement('p');note.className='learning-warning';note.setAttribute('role','alert');
      note.innerHTML=escape(warning)+' '+button('reload','重试','repeat','quiet');host.prepend(note);
    }
  }
}
let correctionRequest=0;
async function beginCorrection(row,queue,listen){
  const seq=++correctionRequest;
  const current=()=>seq===correctionRequest&&route==='mistakes'&&!examLocked;
  try{
    if(row.part==='reading'){
      const tool=await import('./reading-retry.js').catch(()=>null);
      if(!current())return;
      if(!tool){featureUnavailable('订正工具');return;}
      let changed=false,closed=false;
      tool.openReadingRetry(row,{queue,
        onChange:()=>{
          changed=true;refreshCounts();
          // Esc 退出可能比跨标签写入更快。晚到的成绩同样要刷新列表，不能只改侧栏上的数字。
          if(closed&&route==='mistakes')refreshLearningViews();
        },
        onClose:()=>{
          closed=true;
          if(changed&&route==='mistakes')renderLearning();
        },
        onSaveError:msg=>{if(route==='mistakes')toast(msg);}
      });
      return;
    }
    await openCorrection(row,!listen,listen,current);
  }catch{if(current())toast('没有找到和这道题匹配的材料，请检查网络后重试。');}
}
async function openCorrection(row,redo,listen,current,entry){
  const version=row.paper?capturePaperQuestion({paper:row.paper,title:row.title},row.n):null;
  const clip=row.paper?await fetch('/api/papers/'+row.paper+'/evidence/'+row.n).then(r=>r.ok?r.json():null):null;
  if(row.paper&&(!clip||clip.paperId!==row.paper||clip.number!==row.n||clip.questionIndex!==row.n-1||!clip.evidence?.length))throw Error();
  const l=await fetchLesson(clip?.lessonId??row.l?.id),i=clip?.questionIndex??row.i;
  if(!current())return;
  if(!l||!l.questions[i]||(clip?clip.audio!==l.audio.src:l.questions[i].id!==row.q.id))throw Error();
  if(entry&&(l.id!==entry.lesson||l.questions[i].id!==entry.q||i!==entry.i))throw Error();
  // 来自整卷的重练独立保存，不覆盖模考答案，即使整卷已开始下一轮也能重新练这一题。
  const stored=version&&JSON.parse(version.snapshot);
  if(version&&(!stored||stored.paper!==row.paper||stored.part!=='listening'||stored.n!==row.n))throw Error();
  const selected=stored?.done?l.questions[i].answer:letters.indexOf((stored?.review?.choice??stored?.first)||' ');
  const choices=stored?l.questions.map((_,idx)=>idx===i?selected:null):null;
  openReview(l,i,redo,listen,choices);
  listRetryIndex=i;
  if(version&&examReview)Object.assign(examReview,version,{standalone:i});
  rememberReview();
  renderQuestion();
}

async function commitWordBatch(entries,canWrite){
  const {mergeWords}=await import('./word-review.mjs');
  const write=()=>{
    if(!canWrite()||examLocked||route!=='vocab')throw Error('导入已取消。');
    if(!persist(true))throw Error('浏览器暂时无法写入生词，请检查存储空间。');
    const previous=saved.words;
    const {next,added,skipped}=mergeWords(previous,entries);
    if(added){
      // 整批一次 setItem，避免逐词导入留下半份词表。容量不足时恢复当前页面的旧对象。
      saved.words=next;
      if(!persist(true)){saved.words=previous;throw Error('空间不足或浏览器限制了存储，词表未导入。');}
      renderNav();
    }
    return {added,skipped};
  };
  return navigator.locks?navigator.locks.request(storageKey,write):write();
}

// 词条带着复习计划和原句位置。先比较打开编辑器时的快照，再换整条，避免覆盖另一窗口的评分。
async function commitWord({key,prior,nextKey,value,canWrite}) {
  const write=()=>{
    if(canWrite&&!canWrite())return false;
    if(!persist(true))throw Error('浏览器暂时无法写入生词，请检查存储空间。');
    const previous=saved.words;
    if(key&&JSON.stringify(previous[key])!==JSON.stringify(prior))throw Error('这个词已在另一页更新，请重新打开。');
    if(nextKey&&nextKey!==key&&Object.hasOwn(previous,nextKey))throw Error('生词本里已收藏这个词。');
    const next={...previous};
    if(key)delete next[key];
    if(nextKey)next[nextKey]=value;
    saved.words=next;
    if(!persist(true)){saved.words=previous;throw Error('未能保存，请检查浏览器存储后重试。');}
    renderNav();
  };
  return navigator.locks?navigator.locks.request(storageKey,write):write();
}
function lessonWords() {
  if (!lesson) return;
  const words = lesson.vocabulary || [];
  const rows = words.map((w,i) => {
    const inBook = Object.hasOwn(saved.words,norm(w.term));
    const state=inBook?'已收藏':'收藏';
    return `<div class="vocab-row"><div><strong lang="en">${escape(w.term)}</strong><span>${escape(w.meaning)}</span></div>${button('save-word',state,inBook?'check':'plus',inBook?'quiet':'soft-button',`data-word="${i}" aria-label="${state} ${escape(w.term)}" ${inBook?'disabled':''}`)}</div>`;
  }).join('');
  openModal('lesson-words','本课词汇',`<p class="dialog-copy">${escape(lesson.title)}</p><div class="vocabulary-list">${rows||'<p>本组还没有整理词条。</p>'}</div><div class="dialog-actions">${button('custom-word','添加其他单词或短语','plus')}</div>`);
}
async function saveWord(term,meaning,lineId,canWrite,sourceWord){
  const original=lesson;
  const key=norm(term);
  if(!lesson||!key||['__proto__','prototype','constructor'].includes(key))throw Error('请填写有效的英文单词或短语。');
  // 单词按边界匹配，避免把 he 错绑到 the。改成别的词后也不能留下不相关的原句。
  let line;
  if(sourceWord){
    // 仅点击本课词汇收藏时才需要核对词形表，划词和手动输入都不必加载它。
    let tools;
    try{tools=await import('./vocabulary-lines.mjs');}
    catch{throw Error('本课词汇定位暂时无法加载，请检查网络后重试。');}
    if(!canWrite())return false;
    line=tools.vocabularyLine(original,term,lineId,sourceWord);
  }else{
    const anchored=lineId==null?null:original.sentences.find(s=>String(s.id)===String(lineId));
    line=anchored&&containsTerm(anchored.en,term)?anchored:original.sentences.find(s=>containsTerm(s.en,term));
  }
  const value={term:term.trim(),meaning:meaning.trim(),lessonId:line?original.id:'',lessonTitle:line||sourceWord?original.title:'',lineId:line?.id??'',at:Date.now()};
  const written=await commitWord({nextKey:key,value,canWrite});
  return written===false?false:value;
}
function reflectPin(index){
  const line=lesson?.sentences[index];
  const control=$('pin-line');
  control.disabled=!line;
  control.setAttribute('aria-pressed',String(Boolean(line&&saved.lessons[lesson.id]?.pins?.[line.id])));
}
function savePin(id,line,value){
  if(examLocked||!line||!persist(true))return false;
  const state=lessonState({id}),before=state.pins;
  const pins=isRecord(before)?{...before}:{};
  if(value)pins[line]=Date.now();else delete pins[line];
  state.pins=pins;
  if(!persist(true)){state.pins=before;return false;}
  if(route==='studio')reflectPin(player.index);
  return true;
}
function togglePin(){
  if(route!=='studio'||!lesson||examLocked)return;
  const line=lesson.sentences[player.index];
  if(!line)return;
  const add=!saved.lessons[lesson.id]?.pins?.[line.id];
  if(savePin(lesson.id,line.id,add))toast(add?'已加入原声随身听':'已取消收藏');
}
async function openSentenceList(){
  if(examLocked||examDesk?.active())return;
  const page=route;
  player.cancelGap();audio.pause();
  openModal('sentence-list','原声随身听','<p id="opening-list" role="status">正在整理原句…</p>');
  const marker=$('opening-list');
  const active=()=>route===page&&!examLocked&&dialog.open&&modalName==='sentence-list';
  try{
    const {createSentenceList}=await import('./sentence-list.js');
    if(!library.length)await loadLibrary();
    const issues=currentMistakes().filter(row=>row.part==='listening'&&!row.done);
    const papers=issues.length?await listPapers().catch(()=>[]):[];
    if(!active()||!marker.isConnected)return;
    stopPlaylist=createSentenceList({root:$('dialog-body'),audio,active,saved:()=>saved,library,fetchLesson,savePin,toast,
      errors:wrongs().filter(row=>!row.done),issues,papers,
      jump:(row,index)=>{
        closeModal();
        openLesson(row);
        if(route!=='studio')navigate('studio');
        marked=new Set();
        revealLine(index,false,{showTag:false,showTranscript:true});
      },
      browse:()=>{closeModal();navigate('bank');}
    });
  }catch{if(active())featureUnavailable('原声随身听');}
}
const editNote=lineNotes({openModal,closeModal,toast,storageKey,
  current:row=>route==='studio' && row===lesson && !examLocked,
  read:row=>lessonState(row).notes,flush:()=>persist(true)});
let stopExcerpt,stopExamples,stopPlaylist;
function clearClips(){
  stopPlaylist?.();stopPlaylist=undefined;
  stopExcerpt?.();stopExcerpt=undefined;
  stopExamples?.();stopExamples=undefined;
}
const wordChanges=new WeakMap();
function featureUnavailable(name){
  openModal('update',name+'没有载入','<p class="dialog-copy" role="alert">网络可能已断开，或听页刚刚更新。可以先关闭此窗口，联网后再重新加载。</p>'+
    button('reload-page','保存进度并重新加载','repeat','primary'));
}
function openModal(name, heading, html) {
  clearClips();
  const changed=modalName!==name;
  modalName = name;dialog.dataset.kind=name;
  $('dialog-title').textContent = heading;
  $('dialog-body').innerHTML = html;
  if (!dialog.open) dialog.showModal();
  if(changed)dialog.scrollTop=0;
}
function closeModal() {
  clearClips();
  if (dialog.open) dialog.close();
}
dialog.addEventListener('close', () => {
  // dialog.close 的回调会排队，用户可能已经重开另一个面板。
  if (dialog.open) return;
  clearClips();
  coach?.stopCoach();
  activeAI=null;
  $('dialog-body').replaceChildren();
  modalName = ''; resumeAI = false;
});
dialog.addEventListener('click', e => { if (e.target===dialog) closeModal(); });
let activeAI=null;
document.addEventListener('paper-tutor',e=>{ if(!examLocked)showAI(e.detail); });
window.addEventListener('hashchange',()=>{
  correctionRequest++;
  selectionVersion++;
  if(activeAI){activeAI=null;coach?.stopCoach();if(['ai','settings','phone-ai'].includes(modalName))closeModal();}
});
async function forgetAIKey() {
  aiKey=''; coach?.resetCoach();
  $('ai-key').value='';
  const paired=device.canPair;
  settings(resumeAI);
  if(!paired) { toast('已清除密钥和本页问答');return; }
  // 手机有独立的限额授权。只清空输入框时，电脑服务仍可能持有密钥。
  try {
    const r=await fetch('/api/pair/ai',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"enabled":false}'});
    if(!r.ok && r.status!==409)throw Error();
    toast('已清除密钥、问答及手机 AI 授权');
  }catch{toast('本页已清除，手机授权状态待确认，请在「手机连接」检查。');}
}
async function settings(returnToAI = false) {
  if(device.access==='unknown'){
    device=await accessContext();
    if(device.access==='unknown'){toast('暂时无法确认设备授权，请刷新后重试');return;}
  }
  if(returnToAI)coach?.rememberAIForm(activeAI);
  resumeAI = returnToAI;
  if (device.access==='phone') {
    openModal('phone-ai','手机 AI 讲题',`<p class="dialog-copy">${device.aiAvailable?'此手机已获电脑授权，可按题提问。':'在电脑上打开「手机连接」，填写 API Key 后点「授权手机 AI」。'}密钥留在电脑，本次配对最多可提问 ${device.aiLimit || 20} 次。</p>${returnToAI?'<button type="button" class="soft-button" id="back-to-ai">刷新并返回本题</button>':button('refresh-context','刷新授权状态','repeat','soft-button')}`);
    if(returnToAI)$('back-to-ai').onclick=()=>showAI(activeAI);
    return;
  }
  returnToPair=false;
  resumeAI = returnToAI;
  openModal('settings','AI 讲题设置',`<p class="dialog-copy">发送提问时，听页会把密钥和所选内容转交给服务商，按你的 API 账户计费。刷新后本页清除密钥。${device.canPair?'手机授权单独保留至撤销或配对失效。':''}</p><form id="settings-form" autocomplete="off"><label class="field">服务商<select id="ai-provider"><option value="openai">OpenAI</option><option value="deepseek">DeepSeek</option></select></label><label class="field">模型名称<input id="ai-model" maxlength="100" required spellcheck="false" autocapitalize="off"></label><label class="field">API Key<input id="ai-key" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off" maxlength="1024" required placeholder="输入该服务的 API Key"></label><div class="dialog-actions">${aiKey?button('forget-key',device.canPair?'清除密钥及手机授权':'清除密钥','','quiet'):''}<button class="primary" type="submit">${returnToAI?'保存并返回提问':'保存到本次会话'}</button></div></form>`);
  $('ai-provider').value = aiProvider; $('ai-model').value = aiModel; $('ai-key').value = aiKey;
}
async function showAI(request) {
  if(examLocked)return;
  let target=request && request===activeAI?activeAI:null;
  if(!target && request?.kind==='paper')target=paperTutorView(request);
  if(!target){
    const q=question();
    if(route!=='studio' || !q)return;
    const selected=retry ? draft ?? -1 : record()?.selected ?? draft ?? -1;
    target={kind:'listening',api:{lessonId:lesson.id,questionId:q.id,selected},
      heading:'第 '+paperNo(q,questionIndex)+' 题',detail:q.prompt,scope:'会发送当前题目、你的选项、标准答案和所标的原文证据句。',
      placeholder:'例如：我选的选项为什么听起来也对？',busy:'正在根据这道题的原句生成解释…',followup:''};
  }
  activeAI=target;
  // 首次进入讲题才载入问答逻辑。慢网时仍可关闭，返回题面后不再弹回。
  if(!coach){
    openModal('ai','AI 讲题','<p role="status">正在准备这道题的材料…</p>');
    try{coach=await import('./explanation-panel.js');}
    catch{
      if(activeAI===target&&!examLocked&&dialog.open&&modalName==='ai')featureUnavailable('讲题工具');
      return;
    }
    if(activeAI!==target||examLocked||!dialog.open||modalName!=='ai')return;
  }
  if(['unknown','phone'].includes(device.access)){
    const refreshed=await accessContext();
    if(activeAI!==target || examLocked)return;
    if(refreshed.access==='unknown'){
      if(modalName==='ai')closeModal();
      toast('暂时无法确认设备授权，请刷新后重试');return;
    }
    device=refreshed;
  }
  coach.openCoach({target,device,button,icon,openModal,
    credentials:()=>({provider:aiProvider,model:aiModel,key:aiKey}),
    current:()=>activeAI===target && modalName==='ai' && dialog.open && !examLocked,
    refresh:next=>{device=next;}
  });
  // 回听按钮只由题库已核对的证据句生成，模型没有插入第三方链接或自写时间点的入口。
  if(target.kind==='listening'&&route==='studio'&&lesson&&target.api.lessonId===lesson.id&&target.api.questionId===question()?.id){
    const host=$('coach-evidence'),original=lesson,related=question();
    const lines=related.evidence.map(id=>lesson.sentences[indexedSentence(id)]).filter(Boolean);
    if(!host||!lines.length)return;
    const clips=excerptPlayer({audio,player,enabled:()=>host.isConnected&&dialog.open&&modalName==='ai'&&
      !examLocked&&lesson===original&&related===question()});
    stopExcerpt=clips.close;
    host.hidden=false;
    host.innerHTML='<details><summary>核对原声依据 · '+lines.length+' 句</summary>'+lines.map((s,k)=>
      '<button type="button" class="evidence-btn" data-clip="'+k+'" aria-pressed="false"><span class="evidence-time">'+
      icon('play',15)+formatTime(s.start)+'</span><span lang="en">'+escape(s.en)+'</span></button>').join('')+
      '<small role="status"></small></details>';
    const details=host.firstElementChild;
    details.ontoggle=()=>{if(!details.open)clips.stop();};
    host.onclick=e=>{
      const btn=e.target.closest('[data-clip]');
      if(!btn)return;
      const line=lines[Number(btn.dataset.clip)];
      clips.play({btn,notice:host.querySelector('[role=status]'),source:original.audio.src,from:line.start,to:line.end});
    };
  }
}
function showSource() {
  const s = lesson.source;
  const links = [['查看题源',s.url],['原卷',s.paperUrl || s.workbook],['原录音',s.recordingUrl || s.audioUrl || s.recording],['答案册',s.answerKey || s.answerUrl],['许可条款',s.licenseUrl]];
  openModal('source','题目与录音来源',`<p><strong>${escape(s.name)}</strong></p><p class="dialog-copy">${escape(s.rights)}</p><div class="word-actions">${links.map(([t,u])=>sourceLink(u)?`<a class="outline" href="${sourceLink(u)}" target="_blank" rel="noopener noreferrer">${icon('link')}${t}</a>`:'').join('')}<a class="outline" href="/legal.html" target="_blank" rel="noopener noreferrer">${icon('info')}来源与许可</a></div>`);
}
function summary() {
  const {checked,correct,drafts,total}=choiceProgress(lesson);
  const next=lesson.unit&&windowsOf(lesson).find(u=>u.from===lesson.unit.to+1);
  const labels=['答对 '+correct,'答错 '+(checked-correct),drafts&&'待核对 '+drafts,total>checked+drafts&&'未答 '+(total-checked-drafts)].filter(Boolean);
  const chips=lesson.questions.map((q,i)=>{
    const a=chapterAnswer(lesson,q);
    const brief=a?.selected===q.answer?'对':(a?.selected??-1)>=0?'错':!a&&draftOf(lessonState(),q)!==null?'待核对':'未答';
    return button('summary-q',paperNo(q,i)+' · '+brief,'','chip','data-q="'+i+'"');
  });
  const more=next?button('switch-unit','练下一篇','right','primary','data-index="'+(next.from-1)+'"'):button('bank','继续选练','bank','primary');
  openModal('summary',lesson.unit?'本篇结果':'本组结果','<p>'+labels.join(' · ')+'</p><div class="word-actions">'+chips.join('')+
    '</div><div class="dialog-actions">'+(checked>correct?button('back-mistakes','错题本','','quiet'):'')+more+'</div>');
}
// 录音可由多套卷共用。订正始终回写打开它的试卷，并拒绝用旧窗口覆盖新一轮作答。
function capturePaperQuestion(target,n) {
  target.sourceKey='tingye.correction.'+target.paper+'.listening.'+n;
  try {
    target.snapshot=localStorage.getItem(target.sourceKey);
    if(!Object.hasOwn(target,'phaseRaw'))target.phaseRaw=localStorage.getItem('tingye.paper.'+target.paper+'.attempt');
  }catch{target.snapshot=undefined;}
  return target;
}
async function reviewPaperAudio(l,n,choices,paper,phaseRaw,title) {
  const from=location.hash;
  await loadLibrary();
  if(from!==location.hash||!examDesk||examLocked||!l?.questions[n-1])return;
  const version=capturePaperQuestion({paper,title},n);
  if(phaseRaw!==undefined && (version.phaseRaw??'')!==phaseRaw){
    toast('试卷进度已在其他页面更新，请重新打开成绩。');return;
  }
  const entry=history.state?.tyReview;
  const redo=Boolean(entry?.redo&&!entry.book&&entry.paper===paper&&entry.i===n-1&&entry.q===l.questions[n-1].id&&entry.lesson===l.id);
  openReview(l,n-1,redo,false,choices?.slice());
  if(examReview&&paper){Object.assign(examReview,version);rememberReview();showRoute();}
}
function applyExamResult(paper, choices, finishedAt=Date.now()) {
  examReview=null;
  persist(true);
  const state = lessonState(paper);
  paper.questions.forEach((q,i) => {
    const old = checkedAnswer(q,state.answers[q.id]) || {};
    // 交卷重试以原场次结束时间为界。已经记录或后来独立重练过的题不重复累计。
    if(old.at>=finishedAt)return;
    const selected = validListeningChoice(q,choices[i]) ? choices[i] : -1;
    const result = {selected,at:finishedAt,attempts:(old.attempts || 0)+1};
    if (Number.isInteger(old.firstWrong)) result.firstWrong=old.firstWrong;
    else if (selected !== q.answer) result.firstWrong=selected;
    if(old.review)result.review=reviewAfterExam(old.review,selected===q.answer,letters[selected]||'',result.at);
    state.answers[q.id]=result;
    delete state.drafts[q.id];
  });
  const written=persist(true);renderNav();
  return written;
}
function openReview(l, index, redo=false, listen=false, originalChoices=null, mock=null) {
  if (examLocked || examDesk?.active() || !l) return;
  openLesson(l,index,redo);
  transcriptTools.showQuestions(true);
  showStudySection(listen?'transcript-title':'question-title');
  if (originalChoices) { examReview={id:l.id,choices:originalChoices,mock}; renderQuestion(); }
  if(route!=='studio')navigate('studio');
  if(mock)rememberReview();
  if(redo)rewindForRetry();
  else revealLine(indexedSentence(question().evidence[0]),listen);
}
function forLesson(el) { return library.find(l=>l.id===el.dataset.lesson); }
async function mountExamples(host,options){
  const enabled=()=>host.isConnected&&dialog.open&&!examLocked&&(!options.input||host.closest('details')?.open);
  const module=await import('./examples.js').catch(()=>null);
  if(!enabled())return;
  if(!module){
    host.innerHTML='<p role="alert">检索工具加载失败，联网后请重新打开。已填的内容仍在。</p>';
    return;
  }
  stopExamples?.();
  stopExamples=module.bindExamples(host,{...options,audio,player,enabled});
}
function searchExamples(value=''){
  if(examLocked||examDesk?.active())return;
  openModal('examples','搜原句','<div id="examples-panel" class="example-panel"><p role="status">正在打开原声库…</p></div>');
  const host=$('examples-panel');
  mountExamples(host,{initial:value,onOpen:async row=>{
    // 核对最新原文与句号后才允许跳转，旧索引或网络失败不覆盖本机的播放位置。
    await loadLibrary();
    if(!host.isConnected||!dialog.open||examLocked)return;
    const source=library.find(l=>l.id===row.item.id);
    if(!source){toast('这组录音暂时不在当前题库。');return;}
    withLesson(source,full=>{
      if(!host.isConnected||!dialog.open||examLocked)return;
      const l=row.from?projectUnit(full,row.from-1)||full:full;
      const index=l.sentences.findIndex(s=>s.id===row.line&&s.en.trim()===row.en);
      if(index===-1){toast('题库已更新，请刷新后再试。');return;}
      const q=l.questions.findIndex(q=>q.evidence.includes(row.line));
      closeModal();openLesson(l,Math.max(0,q));navigate('studio');marked=new Set();
      revealLine(index,false,{showTag:false,showTranscript:true});rememberTime();
    });
  }});
}
function wordDialog(term,lineId,wordIndex,reading=null,phrase=null,local=false) {
  const selected=typeof term==='string' ? term : (window.getSelection()?.toString().trim() || '');
  const original=reading||local?null:lesson;
  const line=lineId==null?null:original?.sentences.find(s=>String(s.id)===String(lineId));
  openModal('custom-word',line||reading?'原文查词':'收藏单词或短语',`<form id="word-form">
    <label class="field">英文<input required id="word-term" maxlength="120" lang="en" autocomplete="off" pattern="[A-Za-z].*" placeholder="例如 rising air pollution"></label>
    <div data-phonetics hidden></div>
    <div class="word-excerpt" data-excerpt${line||reading?' tabindex="-1" autofocus':''}></div>
    <div class="phrase-list" hidden></div>
    <div class="word-glosses" data-glosses hidden><small role="status"></small><div data-meanings></div></div>
    <button type="button" class="quiet" data-act="atlas-lookup">查看图词与双语例句</button>
    <label class="field">中文释义<textarea required id="word-meaning" rows="2" maxlength="240" autocomplete="off" placeholder="写下这句里的意思"></textarea></label>
    <details class="other-examples"><summary>在其他原句里听这个词</summary><div class="example-panel"></div></details>
    <div class="dialog-actions"><button type="button" class="quiet" data-act="close-dialog">关闭</button>
    <button class="primary" type="submit">加入生词本</button></div></form>`);
  const form=$('word-form'),termField=$('word-term'),meaning=$('word-meaning'),submit=form.querySelector('[type=submit]');
  if(line)form.dataset.lineId=String(line.id);
  if (/^[A-Za-z][\s\S]{0,119}$/.test(selected)) termField.value=selected;
  // 只让本课和本人已有的释义优先自动填写；其余显示通用词典义项，手写修改不会被较晚的请求覆盖。
  function refresh(){
    const {prior}=wordChanges.get(form)||{};
    submit.textContent=prior?(meaning.value.trim()===prior.meaning?'已在生词本':'更新释义'):'加入生词本';
    submit.disabled=Boolean(prior&&meaning.value.trim()===prior.meaning)||form.getAttribute('aria-busy')==='true';
  }
  function capture(){
    const key=norm(termField.value);
    const prior=Object.hasOwn(saved.words,key)?saved.words[key]:null;
    wordChanges.set(form,{key,prior,original,reading,local});
    refresh();
  }
  termField.addEventListener('input',capture);capture();
  const examples=form.querySelector('.other-examples');
  examples.addEventListener('toggle',()=>{
    stopExamples?.();stopExamples=undefined;
    if(examples.open&&examples.isConnected)mountExamples(examples.querySelector('.example-panel'),{
      input:termField,omit:line&&{id:original.id,line:line.id,en:line.en.trim()}
    });
  });
  meaning.addEventListener('input',refresh);
  form.addEventListener('gloss-applied',refresh);
  wordHints(form,termField,meaning,value=>{
    const key=norm(value),prior=wordChanges.get(form)?.prior;
    if(prior?.meaning)return {label:'我的释义',meaning:prior.meaning};
    if(phrase&&key===norm(phrase.term))return {label:'搭配 · '+phrase.base,meaning:phrase.meaning};
    const entry=original?.vocabulary?.find(item=>norm(item.term)===key);
    return entry?.meaning?{label:'本课释义',meaning:entry.meaning}:null;
  });
  // 原句本身不上传。只有词典里有释义的邻近搭配才占一行，手动修改后不再用建议覆盖编辑内容。
  const sentence=reading?.context.text||line?.en;
  if(sentence&&selected&&!phrase){
    const choices=form.querySelector('.phrase-list');
    let edited=false;
    const dismiss=()=>{edited=true;choices.hidden=true;};
    form.addEventListener('input',dismiss,{once:true});
    getLexicon().then(data=>{
      if(edited||!form.isConnected||!dialog.open)return;
      const rows=nearbyPhrases(data,sentence,selected,wordIndex,reading?.context.start);
      if(!rows.length)return;
      choices.textContent='句中搭配';
      for(const row of rows){
        const pick=document.createElement('button');
        pick.type='button';pick.lang='en';pick.className='quiet';pick.textContent=row.term;
        pick.title=row.meaning;
        pick.onclick=()=>{
          if(edited||!form.isConnected||form.getAttribute('aria-busy')==='true')return;
          const source=reading?{...reading,context:{...reading.context,start:row.start}}:null;
          wordDialog(row.term,lineId,row.from,source,row);
        };
        choices.append(pick);
      }
      choices.hidden=false;
    }).catch(()=>{/* 词典连接失败时保留手动输入和现有重试按钮。 */});
  }
  if(reading){
    const excerpt=form.querySelector('[data-excerpt]');
    const {text,start}=reading.context;
    const pos=text.slice(start,start+selected.length).toLowerCase()===selected.toLowerCase()?start:-1;
    const snippet=pos<0?escape(text):escape(text.slice(0,pos))+'<mark>'+escape(text.slice(pos,pos+selected.length))+'</mark>'+escape(text.slice(pos+selected.length));
    excerpt.innerHTML='<p lang="en">'+snippet+'</p><p class="reading-source">'+escape(reading.title)+'</p>';
    excerpt.tabIndex=-1;excerpt.focus({preventScroll:true});
  }else if(line){
    stopExcerpt=excerptControls({form,audio,player,lesson:original,line,text:selected,wordIndex,
      enabled:()=>lesson===original&&dialog.open&&form.isConnected&&!examLocked&&route==='studio'});
    form.querySelector('[data-excerpt]').focus({preventScroll:true});
  }
}
async function openQuickFind(){
  if(examLocked||examDesk?.active()||document.querySelector('dialog[open]'))return;
  player.cancelGap();audio.pause();
  openModal('quick-find','快速查找',`<div class="quick-find">
    <label>${icon('search',19)}<input type="search" placeholder="输入考期、主题、单词或功能" aria-label="查找试卷、单词和功能"
      role="combobox" aria-controls="quick-list" aria-expanded="true" aria-autocomplete="list" maxlength="120" autocomplete="off" autofocus></label>
    <p role="status">正在打开…</p><ul id="quick-list" role="listbox" aria-label="查找结果"></ul></div>`);
  const host=dialog.querySelector('.quick-find');
  const valid=()=>host.isConnected&&dialog.open&&modalName==='quick-find'&&!examLocked&&!examDesk?.active();
  function onSelect(row){
    if(!row||!valid())return;
    closeModal();
    // 查找和取消都保留当前复盘。选定学习页时才走既有的返回流程，保留草稿和题号。
    if(document.body.hasAttribute('data-study-open')){
      if(row.type==='room')return;
      document.querySelector('#embedded-room [data-room-back]')?.click();
    }
    if(row.type==='word'){wordToOpen=row.target;navigate('vocab');}
    else if(row.type==='spell'){startWords='spell';navigate('vocab');}
    else if(row.type==='link'){
      if(row.target.startsWith('#')){if(location.hash!==row.target)location.hash=row.target;}
      else location.assign(row.target);
    }else if(row.type==='queue')openSentenceList();
    else if(row.type==='raw')searchExamples(row.target||'');
    else if(row.type==='settings')settings(false);
    else if(row.type==='room')$('nav').querySelector('.study-room-nav')?.click();
  }
  try{
    const {quickFind}=await import('./quick-find.js');
    if(valid())quickFind({host,onSelect,routes:navNames,words:Object.values(saved.words),full:!openLessonsOnly,room:studyRoomEnabled});
  }catch{if(valid())featureUnavailable('快速查找');}
}
function shortcuts() {
  const rows = route==='studio' ? [['播放或暂停','空格'],['精听上一句 / 下一句','← / →'],['回退或前进五秒','Shift + ← / →'],['开启或关闭单句循环','L'],['收藏或取消收藏当前句','S'],['选择选项','A – D']] :
    [['在控件间移动','Tab'],['反向移动焦点','Shift + Tab'],['确认当前按钮','Enter'],['关闭弹窗','Esc']];
  openModal('shortcuts','键盘快捷键','<div class="key-map">'+rows.map(([s,k])=>'<span>'+s+'</span><kbd>'+k+'</kbd>').join('')+'</div>');
}
// 交卷前所有入口和异步回调都检查模考状态。查词时只填回草稿，由原表单决定是否关联原句。
function openAtlas({ids,term='',form=null}={}){
  const here=route;
  const valid=()=>!examLocked&&!examDesk?.active()&&here===route&&(
    form?form.isConnected&&dialog.open&&modalName==='custom-word':route==='vocab'&&!!wordbook);
  if(!valid())return;
  if(!window.TingAtlas){featureUnavailable('图解词汇');return;}
  window.TingAtlas.open({
    ids,term,valid,single:!!form,peer:'https://words.kaokaofu.top/login?from=atlas',other:'去词页',
    resume:()=>localStorage.getItem(storageKey+'.atlas.position'),
    remember:value=>localStorage.setItem(storageKey+'.atlas.position',value),
    saveLabel:form?'带回释义':'加入生词本',
    importList:()=>{if(valid())document.querySelector('[data-wb="import"]:not([hidden])')?.click();},
    has:row=>!form&&Object.hasOwn(saved.words,norm(row.w)),
    async save(rows,ok){
      if(form){
        const row=rows[0];
        if(term&&row.key!==norm(term))throw Error('请选择和原文一致的词条，避免把其他词的释义写进原句。');
        return row;
      }
      return commitWordBatch(rows.map(row=>({term:row.w,meaning:row.gloss.slice(0,240)})),ok);
    },
    done(result){
      if(!valid())return;
      if(form){
        const input=$('word-term'),meaning=$('word-meaning');
        if(!term){input.value=result.w;input.dispatchEvent(new Event('input',{bubbles:true}));}
        meaning.value=result.gloss.slice(0,240);
        meaning.dispatchEvent(new Event('input',{bubbles:true}));meaning.focus();
      } else {
        wordbook.show();
        toast('新增 '+result.added+' 个词'+(result.skipped?'，已保留 '+result.skipped+' 个原词条':''));
      }
    }
  });
}

const actions = {
  atlas:el=>openAtlas({term:el.dataset.term}),
  'atlas-lookup':()=>openAtlas({term:$('word-term').value.trim(),form:$('word-form')}),
  'quick-find':openQuickFind,
  'search-examples':()=>{
    const text=$('library-search')?.value.trim()||'';
    searchExamples(/^[a-z'’ -]{1,120}$/i.test(text)?text:'');
  },
  'go-exam':()=>{
    if(route==='studio'&&examReview?.paper){
      location.assign('/practice/index.html?paper='+encodeURIComponent(examReview.paper)+'#q'+(questionIndex+1));
      return;
    }
    if(route==='studio'&&lesson?.exam)requestedPaper=lesson.id;
    navigate('exam');
  },
  'go-studio':()=>navigate('studio'), bank:()=>navigate('bank'), reload:()=>{
    dataError='';studioError='';
    if(library.length)showRoute();else loadLibrary();
  },
  'back-mistakes':()=>navigate('mistakes'),
  'jump-text':()=>showStudySection('transcript-title'), 'jump-question':()=>showStudySection('question-title'),
  'open-exam':el=>{ requestedPaper=forLesson(el)?.id; navigate('exam'); },
  'open-lesson':el=>openListeningUnit(forLesson(el),el.dataset.index==null?undefined:Number(el.dataset.index)),
  'choose-unit':chooseUnit,
  'switch-unit':el=>switchUnit(el.dataset.index==null?null:Number(el.dataset.index)),
  play:()=>player.toggle(), 'prev-sentence':()=>player.goLine(Math.max(0,player.index-1)),
  captions:async()=>{
    if(route!=='studio'||!lesson)return;
    $('playback-settings').open=false;
    try{
      await captions.open();
    }catch{toast('字幕小窗暂时没有载入，请再试一次。');}
  },
  'next-sentence':()=>player.goLine(Math.min(lesson.sentences.length-1,player.index+1)),
  sentence:el=>{
    const i=Number(el.dataset.line);
    followQuestion(i);
    if (!audio.paused && player.segment===i) audio.pause();
    else player.goLine(i);
  },
  loop:()=>{ player.setLoop(!player.loop); settingsLoop(); },
  'ab-loop':()=>{
    if (player.markRange() === false) toast('把进度移到 A 点之后，再设 B 点。');
    if(player.range?.end!=null)rememberRange(player.range);
    settingsLoop();
  },
  mute:()=>volume.toggle(),
  following:()=>{ following=!following; saved.prefs.following=following; $('following').setAttribute('aria-pressed',String(following)); if(following) scrollLine(player.index); persist(); },
  'reading-focus':()=>{ saved.prefs.readingFocus = saved.prefs.readingFocus !== true; renderText(); persist(); },
  'toggle-translation':el=>{
    const open=el.getAttribute('aria-expanded')!=='true', note=el.querySelector('.translation-value');
    const line=Number(el.parentElement.querySelector('.sentence').dataset.line)+1;
    el.setAttribute('aria-expanded',String(open)); el.setAttribute('aria-label',(open?'收起':'显示')+'第'+line+'句译文');
    el.querySelector('.translation-hint').hidden=open;
    note.hidden=!open && mode!=='mask'; note.classList.toggle('masked',!open && mode==='mask');
    note.setAttribute('aria-hidden',String(!open));
    if (open) el.setAttribute('aria-describedby',note.id);
    else el.removeAttribute('aria-describedby');
  },
  'pin-line':()=>togglePin(),
  'sentence-list':openSentenceList,
  notes:()=>{
    audio.pause();
    editNote(lesson,Math.max(0,player.index));
  },
  'note-line':el=>{closeModal();revealLine(Number(el.dataset.line),false,{showTag:false,showTranscript:true});},
  'show-text':()=>{ mode='en'; saved.prefs.mode=mode; renderText(); persist(); },
  'prev-q':()=>pickQuestion(questionIndex-1), 'next-q':()=>pickQuestion(questionIndex+1),
  'retry-question':()=>pickQuestion(questionIndex,true),
  choose:el=>choose(Number(el.dataset.option)), submit, hint:()=>revealLine(indexedSentence(question().evidence[0]),false,{showTranscript:true}),
  evidence:el=>revealLine(Number(el.dataset.line),true,{showTranscript:true}), source:showSource, summary,
  'listen-context':()=>{
    const i=indexedSentence(question().evidence[0]);if(i<0)return;
    player.setLoop(false);settingsLoop();
    player.scrub(lesson.sentences[Math.max(0,i-1)].start);player.start();
    if(phoneLayout.matches)showStudySection('transcript-title');
  },
  'dictate-line':()=>setTraining('dictation',true),
  'hear-prompt':()=>{
    const cue=question().promptAudio;
    if(!cue||!player.playClip(cue.start,cue.end)){toast('这道题暂时没有独立题干片段。');return;}
    settingsLoop();
    if(phoneLayout.matches)showStudySection('transcript-title');
    scrollLine(player.indexAt(cue.start));
    if(cue.note)toast(cue.note);
  },
  'summary-q':el=>{ closeModal(); pickQuestion(Number(el.dataset.q)); },
  'ask-ai':showAI, 'ai-settings':()=>settings(true), settings:()=>settings(false),
  pair:()=>phone.open(),'refresh-context':async()=>{device=await accessContext();settings(false);},
  'forget-key':forgetAIKey,
  shortcuts,'close-dialog':closeModal,'lesson-words':lessonWords,'custom-word':wordDialog,
  'save-word':async el=>{
    const original=lesson,w=original?.vocabulary?.[Number(el.dataset.word)];
    const current=()=>original===lesson&&el.isConnected&&dialog.open&&modalName==='lesson-words'&&!examLocked;
    if(!w||el.disabled||!current())return;
    const focused=el.matches(':focus-visible'),info=el.closest('.vocab-row')?.firstElementChild;
    const describe=(message,role)=>{
      if(!info)return;
      const hint=document.createElement('small');
      hint.className='word-status';hint.setAttribute('role',role);
      hint.textContent=message;info.append(hint);
    };
    info?.querySelector('.word-status')?.remove();
    el.disabled=true;el.setAttribute('aria-busy','true');
    try {
      const result=await saveWord(w.term,w.meaning,w.sentenceId??w.lineId,current,w);
      if(!current()||!result)return;
      // 只改这一行，保留长词表的位置。关闭或切换弹窗后，旧任务不能触碰新界面。
      el.className='quiet';el.innerHTML=icon('check')+'已收藏';
      el.setAttribute('aria-label','已收藏 '+w.term);
      if(result.lineId==='')describe('已收藏释义，暂未找到可核对的原句。','status');
      else toast('已加入生词本');
      if(focused&&document.activeElement===document.body){
        const siblings=[...dialog.querySelectorAll('[data-word],[data-act="custom-word"]')];
        siblings.slice(siblings.indexOf(el)+1).find(b=>!b.disabled)?.focus();
      }
    }catch(error){
      if(!current())return;
      el.disabled=false;
      describe(error.message,'alert');
    }finally{el.removeAttribute('aria-busy');}
  },
  'reload-page':()=>{
    // 仅由学生主动刷新。存不下时保留当前页，避免丢掉离线状态和本题草稿。
    if(editNote.hasUnprotectedDrafts?.()){
      const message='有笔记未能暂存，请先保存或复制，再重新加载。';
      if(dialog.open)$('dialog-body').querySelector('[role=alert]')?.replaceChildren(message);
      else toast(message);
      return;
    }
    rememberTime();
    if(persist(true))location.reload();
    else if(dialog.open)$('dialog-body').querySelector('[role="alert"]')?.replaceChildren('本页还有未保存的修改，请留在本页并检查浏览器存储空间。');
    else toast('仍有未保存的修改，已暂停刷新。');
  },
  'export-words':()=>wordbook?.exportWords()
};
document.addEventListener('click',e=>{
  if ($('reading-settings').open && !$('reading-settings').contains(e.target)) $('reading-settings').open=false;
  const playbackSettings=$('playback-settings');
  if (playbackSettings.open && !playbackSettings.contains(e.target)) playbackSettings.open=false;
  if (studyTools.open && !studyTools.contains(e.target)) studyTools.open=false;
  const pairing=e.target.closest('[data-pair]');
  if (pairing) { phone.click(pairing.dataset.pair); return; }
  const wordAction=e.target.closest('[data-wb]');
  if(wordAction&&!wordAction.disabled&&!examLocked&&route==='vocab'){wordbook.act(wordAction);return;}
  const b=e.target.closest('[data-act]');
  if (!b || b.disabled || b.getAttribute('aria-disabled')==='true') return;
  if (studyTools.contains(b) && !b.hasAttribute('aria-pressed')) {
    studyTools.open=false;
    studyTools.querySelector('summary').focus({preventScroll:true});
  }
  if (examLocked && ['settings','shortcuts'].includes(b.dataset.act)) return;
  const task=Object.hasOwn(actions,b.dataset.act) && actions[b.dataset.act];
  if (task) task(b);
});
document.addEventListener('input',e=>{
  if (e.target.id==='seek' && lesson) {
    player.scrub(Number(e.target.value));
    if (following) { followQuestion(player.index); scrollLine(player.index); }
  }

  if (e.target.id==='volume-level') {
    volume.adjust(Number(e.target.value)/100);
  }
});
document.addEventListener('change',e=>{
  const v=e.target.value;
  switch (e.target.id) {
    case 'seek': rememberTime(); break;
    case 'highlight-style': highlightStyle=v; saved.prefs.highlightStyle=v; renderText(); persist(); break;
    case 'text-mode': mode=v; saved.prefs.mode=v; renderText(); if(following)scrollLine(player.index); persist(); break;
    case 'speed': audio.playbackRate=Number(v); saved.prefs.speed=v; persist(); break;
    case 'display-wave': saved.prefs.waveform=e.target.checked;waveWrap.classList.toggle('with-wave',e.target.checked);player.tick(false);persist();break;
    case 'repeat-count':case 'repeat-gap':
      saved.prefs.repeatCount=Number($('repeat-count').value);
      saved.prefs.repeatGap=Number($('repeat-gap').value);settingsLoop();persist();break;
    case 'ai-provider':
      $('ai-model').value=v===aiProvider ? aiModel : models[v];
      $('ai-key').value=v===aiProvider ? aiKey : '';
      break;
  }
});
document.addEventListener('submit',async e=>{
  const id=e.target.id;
  if (!['settings-form','word-form'].includes(id)) return;
  e.preventDefault();
  if (id==='settings-form') {
    const key=$('ai-key').value.trim(), model=$('ai-model').value.trim();
    if (!key || !model) { toast('请填写模型名称和 API Key'); return; }
    if (!/^[\x21-\x7e]+$/.test(key) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}$/.test(model)) {
      toast('密钥不能包含空格。模型名称请填写服务商提供的模型 ID。');return;
    }
    if (key!==aiKey || model!==aiModel || aiProvider!==$('ai-provider').value) coach?.resetCoach();
    aiKey=key; aiProvider=$('ai-provider').value; aiModel=model;
    if (returnToPair) { returnToPair=false; phone.open(); }
    else if (resumeAI) { resumeAI=false; showAI(activeAI); } else closeModal();
    toast('AI 设置已保存到本次会话');
  } else if (id==='word-form') {
    const term=$('word-term').value.trim(), meaning=$('word-meaning').value.trim();
    const form=e.target,submit=form.querySelector('[type=submit]');
    const {key,prior,original,reading,local}=wordChanges.get(form)||{};
    const current=()=>form.isConnected&&dialog.open&&modalName==='custom-word'&&!examLocked&&
      (local?filePage()&&localPage:reading?reading.current():original===lesson);
    if (!term||!meaning||submit.disabled||norm(term)!==key||!current()) return;
    form.setAttribute('aria-busy','true');
    submit.disabled=$('word-term').disabled=$('word-meaning').disabled=true;
    try{
      if(prior)await commitWord({key,prior,nextKey:key,value:{...prior,meaning},canWrite:current});
      else if(reading||local){
        if(['__proto__','prototype','constructor'].includes(key))throw Error('请填写有效的英文单词或短语。');
        const value={term,meaning,lessonId:'',lineId:'',lessonTitle:'',at:Date.now()};
        // 学生改成另一个词时，不带入无关原句。改为句中的短语时仍能保留对应语境。
        if(reading&&containsTerm(reading.context.text,term)){
          value.lessonTitle=reading.title;
          const {text,start}=reading.context;
          const idx=norm(text.slice(start,start+term.length))===key?start:text.toLowerCase().indexOf(key);
          value.reading={...reading.context,start:idx<0?0:idx};
        }
        await commitWord({nextKey:key,value,canWrite:current});
      }
      else await saveWord(term,meaning,form.dataset.lineId,current);
      if(!current())return;
      closeModal();
      toast(prior?'已更新释义':'已加入生词本');
    }catch(error){
      if(!current())return;
      let msg=e.target.querySelector('[role=alert]');
      if(!msg){msg=document.createElement('p');msg.setAttribute('role','alert');e.target.append(msg);}
      msg.textContent=error.message;
    }finally{
      form.setAttribute('aria-busy','false');
      for(const field of form.querySelectorAll('input,textarea'))field.disabled=false;
      submit.disabled=false;
    }
  }
});
document.addEventListener('keydown',e=>{
  if(trainingMode!=='reading' || document.querySelector('dialog[open]') && !dialog.open)return;
  if(!examLocked&&!e.repeat&&!e.altKey&&!e.isComposing&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'&&!dialog.open){
    e.preventDefault();openQuickFind();return;
  }
  if(document.body.hasAttribute('data-study-open'))return;
  if (e.key==='Escape' && $('reading-settings').open && !dialog.open) {
    $('reading-settings').open=false; $('reading-settings').querySelector('summary').focus(); return;
  }
  if ($('playback-settings').open && e.key==='Escape' && !$('dialog').open) {
    $('playback-settings').open=false;
    $('playback-settings').querySelector('summary').focus();
    return;
  }
  if (studyTools.open) {
    if (e.key==='Escape') {
      e.preventDefault();
      studyTools.open=false;
      studyTools.querySelector('summary').focus();
    }
    return;
  }
  if (dialog.open || route!=='studio' || !lesson || e.altKey || e.ctrlKey || e.metaKey ||
    e.target.closest('input,select,textarea,button,a,summary,[contenteditable=true]') || e.repeat) return;
  const k=e.key.toLowerCase();
  if(e.shiftKey && (k==='arrowleft'||k==='arrowright')){
    e.preventDefault();player.scrub(player.position+(k==='arrowleft'?-5:5));return;
  }
  if(k==='s'){e.preventDefault();togglePin();return;}
  if ([' ','arrowleft','arrowright','l'].includes(k)) {
    e.preventDefault();
    actions[{' ':'play',arrowleft:'prev-sentence',arrowright:'next-sentence',l:'loop'}[k]]();
  } else if (/^[a-d]$/.test(k)) choose(letters.indexOf(k.toUpperCase()));
});
studyTools.addEventListener('focusout',e=>{
  if (e.relatedTarget && !studyTools.contains(e.relatedTarget)) studyTools.open=false;
});
window.addEventListener('hashchange',showRoute);
document.querySelector('.skip').onclick=e=>{e.preventDefault();$('main').focus();};
document.addEventListener('tingye-theme',()=>{if(route==='studio'&&lesson)player.tick(false);});
new MutationObserver(refreshShelf).observe($('other-view'),{childList:true});
// 另一页交卷可能连续写入 55 条记录。合并这批事件，并让当前输入和弹窗保持可用。
let syncTimer=0, pendingLearning=false, dueTimer=0;
const tracksDue=()=>['progress','mistakes','vocab'].includes(route);
// 只等待最早的一条复习到期，不做定时轮询。浏览器后台会冻结定时器，重新可见时主动核对一次。
function scheduleUpdate(at){
  clearTimeout(dueTimer);
  if(!tracksDue() || !Number.isFinite(at))return;
  dueTimer=setTimeout(()=>{
    if(!document.hidden && tracksDue())refreshLearningViews();
  },Math.min(2147483000,Math.max(250,at-Date.now()+80)));
}
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden && tracksDue())refreshLearningViews();
});
function refreshLearningViews() {
  clearTimeout(syncTimer);
  pendingLearning=true;
  syncTimer=setTimeout(()=>{
    renderNav();
    if(document.querySelector('dialog[open]')||document.activeElement?.matches('input,textarea,select'))return;
    pendingLearning=false;
    if(tracksDue())renderLearning();
    if(route==='studio' && !retry && !examReview)renderQuestion();
  },150);
}
function reconcileStudy() {
  const raw=localStorage.getItem(storageKey),other=parseStudy(raw);
  if (!other || savedRaw===raw) return;
  const previous=lesson && saved.lessons[lesson.id];
  saved=normalizeStudyState(mergeStudyChanges(parseStudy(savedRaw)||{},saved,other));
  volume.sync(saved.prefs);
  savedRaw=raw;parseStudyValid=true;
  if(route==='studio')reflectPin(player.index);
  if(lesson && audio.paused && !retry && !examReview && listRetryIndex===null && trainingMode==='reading') {
    const next=saved.lessons[lesson.id];
    if(previous?.position!==next?.position || previous?.index!==next?.index || saved.lastLesson!==lesson.id){
      // 新进度属于另一个标签。暂停页不抢播放，也不能在 pagehide 时把旧位置写回。
      lastSavedClock=player.position;
      if(route!=='studio')lesson=null;
      else if(!dialog.open && saved.lastLesson===lesson.id && next){
        const row=lesson;
        lesson=null;openLesson(resumedLesson(row.original||row,saved));
      }
    }
  }
}
for(const name of ['close','focusout'])document.addEventListener(name,()=>{
  if(pendingLearning)refreshLearningViews();
},true);
window.addEventListener('storage',e=>{
  if(e.key!==null && !e.key.startsWith('tingye.'))return;
  // 目录和生词本按需加载，另一页开考时也要接入同一场模考并隐藏解析。
  if(!examDesk&&(e.key==='tingye.exam.v1'||e.key===null)){
    if(resumeExamIfNeeded()||e.key!==null)return;
  }
  if(e.key===null || e.key.startsWith('tingye.correction.'))cachedMistakes=undefined;
  if (e.key===storageKey || e.key===null) {
    try { reconcileStudy(); } catch { /* 另一页面可能暂时无法读取，保留本页已有答案。 */ }
  }else if(!/^(tingye\.correction\.|tingye\.paper\..+\.(attempt|updated-ms)|tingye\.exam\.result\.|tingye\.skill\.v1\.)/.test(e.key))return;
  refreshLearningViews();
});
window.addEventListener('pageshow',e=>{
  if(!e.persisted)return;
  if(!examDesk&&resumeExamIfNeeded())return;
  if(filePage())mountLocal();
  cachedMistakes=undefined;
  try{reconcileStudy();}catch{ /* 返回缓存时仍可使用本页进度。 */ }
  refreshLearningViews();
});
window.addEventListener('pagehide',()=>{
  if(filePage()){
    if(dialog.open)closeModal();
    releaseLocal();
  }
  rememberTime(); persist(true);
  // 返回缓存中的页面也不恢复明文密钥或上一个人的问答。
  aiKey=''; coach?.resetCoach();
  if(['settings','ai','phone-ai','pair'].includes(modalName))closeModal();
});
new ResizeObserver(()=>{ if(lesson && route==='studio') player.tick(false); }).observe($('wave'));
new ResizeObserver(()=>{ if(pendingTranscriptLine)positionTranscript(); }).observe($('sentences'));
document.querySelectorAll('[data-icon]').forEach(el=>{ el.innerHTML=icon(el.dataset.icon); });
if ([...$('speed').options].some(o=>o.value===saved.prefs.speed)) $('speed').value=saved.prefs.speed;
// 进入错题或模考只需要索引。等学生真的打开精听，才获取那一课的字幕、波形和时间轴。
let studioRequest=null,studioError='';
function prepareStudio(){
  const entry=history.state?.tyReview,version=selectionVersion;
  const current=()=>route==='studio'&&!lesson&&!examLocked&&version===selectionVersion;
  async function restore(){
    if(entry?.book){
      // 必须能找到同一来源的错题。导入记录或清除错题后，不能将旧重练悄悄转成普通作答。
      const row=entry.paper
        ? currentMistakes().find(r=>r.paper===entry.paper&&r.part==='listening'&&r.n===entry.i+1)
        : wrongs().find(r=>r.l.id===entry.lesson&&r.q.id===entry.q&&r.i===entry.i);
      if(!row)throw Error('missing correction');
      return openCorrection(row,entry.redo,false,current,entry);
    }
    const row=entry?.redo||entry?.mock?library.find(l=>l.id===entry.lesson):
      library.find(l=>l.id===saved.lastLesson)||library.find(l=>l.id==='cet4-2020-12-1-n1')||library.find(l=>!l.exam)||library[0];
    const full=row&&await fetchLesson(row.id);
    if(!full||entry&&full.questions[entry.i]?.id!==entry.q)throw Error('missing lesson');
    if(!current())return;
    if(entry?.mock){
      // 模考复盘只认本场原始成绩，不能把后来独立订正的答案冒充当时的作答。
      const result=examDesk?.resultFor(row);
      if(result?.id!==entry.mock)throw Error('expired result');
      return openReview(full,entry.i,entry.redo,false,result.choices.slice(),entry.mock);
    }
    if(entry?.redo){
      const target=resumedLesson(full,saved);
      const scoped=target.unit&&entry.i>=target.unit.from-1&&entry.i<target.unit.to;
      openReview(scoped?target:full,scoped?entry.i-target.unit.from+1:entry.i,true);
    }
    else openLesson(resumedLesson(full,saved));
  }
  studioRequest=restore().catch(error=>{
    if(current())studioError=error.message==='expired result'?'这场模考的成绩已更新，请从听力模考重新打开。':
      entry?.book?'无法恢复这道错题，请检查网络或从错题本重新打开。':'这组原声没有载入，请检查网络后重试。';
  })
    .finally(()=>{studioRequest=null;if(route==='studio')showRoute();});
}
// 普通试卷按科目载入；只有进入听力学习工作台，才需要兼容旧进度的完整学习记录。
function loadLibrary(){
  if(fullRequest)return fullRequest;
  if(library.length)return Promise.resolve();
  fullRequested=true;
  fullRequest=loadLearningData().finally(()=>{fullRequest=null;});
  return fullRequest;
}
let checkingExam=false,examModuleError=false;
function retryLibrary(){
  return examModuleError?button('reload-page','重新加载页面','repeat','primary'):button('reload','重试','repeat','outline');
}
function setExamLock(active){
  examLocked=active;
  if(active)window.TingAtlas?.close();
  document.body.classList.toggle('exam-in-progress',active);
  document.querySelector('.top-actions').hidden=active;
  if(!active)return;
  releaseLocal();
  leaveSkills();
  document.dispatchEvent(new Event('tingye:exam-lock'));
  if(dialog.open)closeModal();
  coach?.stopCoach();
  audio.pause();
}
function showExamCheck(){
  $('studio').hidden=true;
  $('page-title').hidden=true;
  $('other-view').hidden=false;
  $('other-view').innerHTML='<section data-exam-check>'+
    (dataError?emptyState('question','暂时无法恢复模考',dataError+' 核对之前已暂停其它练习。',retryLibrary()):
      '<p role="status">正在核对未交卷的模考…</p>')+'</section>';
}
async function loadLearningData() {
  loading=true; dataError='';examModuleError=false;
  if(checkingExam)showExamCheck();
  try {
    const [response,desk]=await Promise.all([
      fetch('/api/library?view=study',{signal:AbortSignal.timeout(18000)}),
      import('./exam.js').catch(()=>null)
    ]);
    if(!desk){examModuleError=true;throw Error('考试模块载入失败');}
    if (!response.ok) throw new Error();
    const result=await response.json();
    if (!Array.isArray(result)) throw new Error();
    library=result.sort((a,b)=>Number(Boolean(b.exam))-Number(Boolean(a.exam)) ||
      Number(a.source.public)-Number(b.source.public) || String(a.id).localeCompare(String(b.id),'en'));
    const papers=library.filter(l=>l.exam);
    examDesk?.dispose?.();
    examDesk=desk.createExamDesk({
      root:$('other-view'),library:papers,toast,volume,onReview:(l,i,choices,id)=>withLesson(l,full=>{
        if(examDesk?.resultFor(l)?.id!==id){toast('模考成绩已更新，请重新打开。');return;}
        openReview(full,i,false,false,choices,id);
      }),
      onFinish:applyExamResult,onActive:active=>{
        setExamLock(active);
        if(active&&route!=='exam')navigate('exam');
      }
    });
  } catch (error) {
    library=[];
    dataError=examModuleError?'页面资源暂时不可用，请联网后重新加载。':'听力题库暂时无法加载，请检查网络后重试。';
    console.error('题库启动失败',error.name,error.message);
  } finally {
    loading=false;
    if(checkingExam){
      if(examDesk){
        checkingExam=false;
        if(!examDesk.active())setExamLock(false);
      }
      showRoute();
    }else if(!['papers','vocab','skills'].includes(route)&&!filePage()||examDesk?.active())showRoute();
    else renderNav();
  }
}
const transcriptTools=bindTranscriptTools({
  getLesson:()=>lesson, player, audio, getPrefs:()=>saved.prefs, persist, openModal, closeModal, wordDialog, followQuestion,
  locate:i=>revealLine(i,false,{showTag:false,showTranscript:true})
});
accessContext().then(context=>{device=context;document.querySelector('.phone-entry').hidden=!device.canPair;});
function resumeExamIfNeeded(){
  let savedExam;
  try{savedExam=JSON.parse(localStorage.getItem('tingye.exam.v1')||'null');}catch{}
  if(!openLessonsOnly&&savedExam?.status==='active'&&savedExam.id&&savedExam.paperId&&
     Array.isArray(savedExam.choices)&&savedExam.choices.length){
    if(!checkingExam){
      // 上一页可能还在下载旧卷、错题或讲题。要在等待题库前覆盖旧内容，并撤掉这些异步请求。
      checkingExam=true;
      selectionVersion++;centerVersion++;correctionRequest++;
      leavePapers();
      scheduleUpdate(null);
      setExamLock(true);
      route='checking';
      showExamCheck();
    }
    loadLibrary();
    return true;
  }
  if(checkingExam){
    checkingExam=false;setExamLock(false);showRoute();
  }
  return false;
}
// 冷启动发现模考未交卷时先恢复考试锁，避免旧回听链接抢先载入已揭晓答案。
if(!resumeExamIfNeeded())showRoute();
$('opening')?.remove();
