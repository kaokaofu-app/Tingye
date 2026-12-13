import {materialWindows,materialName,materialRange} from './exam-sections.mjs';
import {answerFrom,draftOf} from './listening-history.mjs';

// 页面中的「本篇」是整卷的一种视图。题目、原句、音频时间与个人记录始终使用原卷 ID。
const cached=new WeakMap();
export function windowsOf(lesson) {
  const source=lesson?.original||lesson;
  if(!source?.exam)return [];
  if(Array.isArray(source.windows))return source.windows;
  if(!cached.has(source))cached.set(source,materialWindows(source));
  return cached.get(source);
}
export function windowOf(lesson,index){
  return windowsOf(lesson).find(part=>part.from<=index+1&&part.to>=index+1);
}
export function sourceIndex(lesson,index){
  return (lesson?.unit?.from??1)-1+index;
}
export function projectUnit(lesson,index){
  const source=lesson?.original||lesson;
  const unit=windowOf(source,index);
  if(!unit||!source.sentences)return;
  const questions=source.questions.slice(unit.from-1,unit.to);
  const sentences=source.sentences.slice(unit.first,unit.last+1);
  if(questions.length!==unit.to-unit.from+1||!sentences.length)return;
  // 词时钟仍用原句 id。波形只显示当前音轨区间，不让进度条与旁边时长错位。
  const audio={...source.audio};
  if(Array.isArray(audio.peaks)&&audio.peaks.length){
    const rate=audio.peaks.length/audio.duration;
    audio.peaks=audio.peaks.slice(Math.floor(unit.start*rate),Math.ceil(unit.end*rate));
  }
  return {...source,original:source,unit,audio,questions,sentences};
}
export function resumedLesson(lesson,saved){
  const last=saved?.prefs?.lastUnit;
  const state=saved?.lessons?.[lesson?.id];
  if(!Number.isInteger(last?.from)||last.id!==lesson?.id||!Number.isInteger(state?.index))return lesson;
  const part=windowOf(lesson,state.index);
  if(!part||part.from!==last.from||state.position<part.start-.1||state.position>part.end+.1)return lesson;
  return projectUnit(lesson,state.index)??lesson;
}
// 选过但未核对的是草稿。原卷漏答记入“未作答”，不能用同题旧草稿代替交卷结果。
export function listeningProgress(lessons,l,unit=null) {
  const list=unit?l.questions.slice(unit.from-1,unit.to):l.questions;
  const state=lessons?.[l.id];
  let checked=0,correct=0,drafts=0,at=0;
  for(const q of list){
    const answer=answerFrom(lessons||{},l,q);
    if(answer){
      if(answer.selected>=0)checked++;
      if(answer.selected===q.answer)correct++;
      if(Number.isSafeInteger(answer.at)&&answer.at<=8.64e15)at=Math.max(at,answer.at);
    }else if(draftOf(state,q)!==null)drafts++;
  }
  return {total:list.length,checked,correct,drafts,chosen:checked+drafts,at};
}
export function unitTitle(lesson,unit){
  const m=lesson.questions[unit.from-1]?.material;
  return m?materialName(m)+' · '+materialRange(m):materialRange(unit);
}
export function playTime(unit){
  // 筛选显示向上取整，标为两分钟内的材料不会超过 120 秒。
  return Math.ceil((unit.end-unit.start)*100-1e-7)/100;
}

// 同一份 2020 真题同时有分段课和整套卷。优先展示真实打开过的课，避免一次选择出现两份进度。
export function listeningHistory(library,saved){
  const items=[],lessons=saved.lessons||{};
  for(const l of library){
    const state=lessons[l.id];
    if(!state)continue;
    const started=Number.isInteger(state.index)&&state.index>=0&&state.index<l.questions.length;
    const position=Number.isFinite(state.position)&&state.position>0?Math.min(state.position,l.audio.duration):0;
    if(!started&&!position)continue;
    const part=windowOf(l,state.index);
    // 上次点击过整卷时保留整卷入口，不因刚好播到某一篇就强制切片。
    const explicit=saved.prefs?.lastUnit;
    const scoped=part&&explicit?.id===l.id&&explicit.from===part.from;
    const unit=scoped?part:null;
    const stats=listeningProgress(lessons,l,unit);
    if(!stats.chosen&&!position)continue;
    const last=l.id===saved.lastLesson;
    const title=unit?l.title+' · '+unitTitle(l,unit):l.title;
    const index=started?state.index:0;
    const other=nextPractice(library,l,unit,lessons);
    items.push({l,unit,stats,index,position,last,title,other});
  }
  return items.sort((a,b)=>Number(b.last)-Number(a.last)||b.stats.at-a.stats.at);
}
function nextPractice(library,l,unit,lessons){
  const windows=windowsOf(l);
  const choices=unit?windows.map(u=>({l,unit:u})):(!l.exam?library.filter(row=>!row.exam&&row.collection===l.collection).map(l=>({l})):[]);
  const start=choices.findIndex(row=>row.l===l&&row.unit===unit);
  for(let i=1;i<choices.length;i++){
    const next=choices[(start+i)%choices.length];
    const stats=listeningProgress(lessons,next.l,next.unit);
    if(stats.checked>=stats.total)continue;
    const title=next.unit?unitTitle(l,next.unit):next.l.title;
    const index=(next.unit?.from??1)-1;
    const duration=next.unit?playTime(next.unit):next.l.audio.duration;
    return {l:next.l,index,title,duration};
  }
}
