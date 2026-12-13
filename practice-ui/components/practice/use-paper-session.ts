import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {memory} from '../../../public/paper-attempt.js';
import type {Attempt} from '@/lib/local-paper';

type DraftIssue='conflict'|'unsaved';
export type DraftPart='writing'|'translation';
type Answers=Record<string,string>;
type ClockActions={persist:()=>boolean;sync:()=>void};
const draftNames:DraftPart[]=['writing','translation'];
const initialNotice=(attempt:Attempt)=>attempt.invalid?'本卷历史记录无法读取。已停止写入，请先保留备份，再恢复记录。':
  attempt.blocked?'浏览器已禁止保存作答。请允许本站使用本地存储，再重新打开此卷。':'';

// 只有行动成功才记住位置。题卡链接保留显式跳转，答题后不让旧锚点抢占刷新位置。
function syncAnchor(id:string){
  if(location.hash&&location.hash!=='#'+id&&/^#(?:q\d+|part-(?:writing|translation))$/.test(location.hash))
    history.replaceState(null,'',location.pathname+location.search+'#'+id);
}

export function usePaperSession(attempt:Attempt,clock:ClockActions,onCommit:()=>void){
  const initial=useMemo(()=>attempt.read(),[attempt]);
  const [answers,setAnswers]=useState<Answers>(initial.answers);
  const [drafts,setDrafts]=useState(initial.drafts);
  const [flagged,setFlagged]=useState<number[]>(()=>attempt.readFlags());
  const [notice,setNotice]=useState(initial.released.length?'已保留旧草稿中题号靠前的选择，请重填第 '+initial.released.join('、')+' 空。':'');
  const [stale,setStale]=useState(false);
  const [timerFailed,setTimerFailed]=useState(false);
  const [issues,setIssues]=useState<Partial<Record<DraftPart,DraftIssue>>>({});
  const pending=useRef(issues);
  const latest=useRef(answers);
  const choicesInFlight=useRef(new Map<number,{expected:string;count:number}>());
  const draftValues=useRef(drafts);
  const expected=useRef(initial.drafts);
  const graded=Boolean(attempt.result);
  const locked=initialNotice(attempt);
  const changeAnswers=useCallback((value:Answers)=>{
    latest.current=value;
    setAnswers(value);
  },[]);
  const changeLocalDraft=useCallback((part:DraftPart,value:string)=>{
    draftValues.current={...draftValues.current,[part]:value};
    setDrafts(draftValues.current);
  },[]);
  const reportIssue=useCallback((part:DraftPart,issue?:DraftIssue)=>{
    if(pending.current[part]===issue)return;
    const next={...pending.current};
    if(issue)next[part]=issue;
    else delete next[part];
    pending.current=next;
    setIssues(next);
  },[]);
  const saveDraft=useCallback((part:DraftPart,value:string)=>{
    const old=expected.current[part];
    if(attempt.draft(part,value,old)){
      expected.current={...expected.current,[part]:value};
      reportIssue(part);
      syncAnchor('part-'+part);
      return;
    }
    reportIssue(part,memory(attempt.draftKey(part))!==old?'conflict':'unsaved');
  },[attempt,reportIssue]);
  const changeDraft=useCallback((part:DraftPart,value:string)=>{
    if(graded)return;
    changeLocalDraft(part,value);
    if(pending.current[part]!=='conflict')saveDraft(part,value);
  },[graded,changeLocalDraft,saveDraft]);
  const resolveDraft=useCallback((part:DraftPart,keep:boolean)=>{
    if(!attempt.current()){setStale(true);return;}
    expected.current={...expected.current,[part]:memory(attempt.draftKey(part))};
    if(keep)saveDraft(part,draftValues.current[part]);
    else {
      changeLocalDraft(part,expected.current[part]);
      reportIssue(part);
    }
  },[attempt,saveDraft,changeLocalDraft,reportIssue]);

  useEffect(()=>{
    function sync(event:StorageEvent){
      if(!event.key||event.key===attempt.phaseKey){
        // 被另一标签交卷或重新开始后，即便本页要保留未解决的草稿，也不能沿用旧题继续播放。
        if(!event.key||!attempt.current())document.querySelector<HTMLAudioElement>('main audio')?.pause();
        // 其他窗口先交卷时，不能自动刷新掉本页尚未成功保存的作文。
        if(Object.keys(pending.current).length||!event.key){setStale(true);return;}
        if(!attempt.current()){
          history.replaceState(null,'',location.pathname+location.search);
          onCommit();
        }
        return;
      }
      if(graded||!event.key.startsWith(attempt.base))return;
      if(event.key===attempt.elapsedKey){clock.sync();return;}
      if(event.key===attempt.metadataKey||event.key.startsWith(attempt.flagPrefix)){
        setFlagged(attempt.readFlags());
        return;
      }
      for(const part of draftNames){
        if(event.key!==attempt.draftKey(part))continue;
        const other=memory(event.key);
        if(expected.current[part]===other)return;
        if(pending.current[part]||document.activeElement?.id==='draft-'+part){
          reportIssue(part,'conflict');
        }else{
          expected.current={...expected.current,[part]:other};
          changeLocalDraft(part,other);
        }
        return;
      }
      if(/\.(?:listening|reading)\.(?:\d+|word-bank)$/.test(event.key))changeAnswers(attempt.read().answers);
    }
    const persist=()=>{if(!graded&&!locked&&attempt.current())setTimerFailed(!clock.persist());};
    const timer=graded||locked?0:window.setInterval(persist,15000);
    // 新标签打开时请已有标签保存当前计时，多窗口重叠使用的时间只记一次。
    let peers:BroadcastChannel|null=null;
    try{
      if(!graded&&!locked&&typeof BroadcastChannel!=='undefined'){
        peers=new BroadcastChannel(attempt.elapsedKey);
        peers.onmessage=persist;
        peers.postMessage('checkpoint');
        clock.sync();
      }
    }catch{ /* 禁用跨标签通信时仍通过 storage 事件同步。 */ }
    const visibility=()=>{if(document.visibilityState==='hidden')persist();};
    const position=()=>{
      const id=location.hash.slice(1);
      if(!graded&&document.getElementById(id))attempt.remember(id);
    };
    const restore=(event:PageTransitionEvent)=>{
      if(!event.persisted)return;
      // 浏览器前进/后退缓存期间可能错过其他页面的更新。
      if(!attempt.current()){
        if(Object.keys(pending.current).length)setStale(true);
        else onCommit();
        return;
      }
      if(!graded){
        changeAnswers(attempt.read().answers);
        setFlagged(attempt.readFlags());
        for(const part of draftNames)sync({key:attempt.draftKey(part)} as StorageEvent);
        clock.sync();
      }
    };
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',persist);
    window.addEventListener('pageshow',restore);
    window.addEventListener('storage',sync);
    window.addEventListener('hashchange',position);
    return ()=>{
      clearInterval(timer);
      peers?.close();
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',persist);
      window.removeEventListener('pageshow',restore);
      window.removeEventListener('storage',sync);
      window.removeEventListener('hashchange',position);
    };
  },[attempt,clock,graded,locked,onCommit,changeAnswers,changeLocalDraft,reportIssue]);

  const dirty=draftNames.find(part=>issues[part]);
  useEffect(()=>{
    if(!dirty)return;
    const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue=true;};
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);

  const pick=useCallback(async(no:number,letter:string)=>{
    if(graded||locked||stale)return false;
    // 同一窗口快速改选时，上一笔可能仍在等浏览器分配写锁。仅接续本页写成功的值；
    // 其他窗口插入的选择仍然必须由学生核对，不能当成本页的上一步直接覆盖。
    const batch=choicesInFlight.current.get(no)??{expected:latest.current[no]||'',count:0};
    batch.count++;
    choicesInFlight.current.set(no,batch);
    const ok=await attempt.exclusive(()=>{
      const saved=attempt.pick(no,letter,batch.expected);
      if(saved)batch.expected=letter;
      return saved;
    });
    if(--batch.count)return false;
    choicesInFlight.current.delete(no);
    if(!attempt.current()){setStale(true);return false;}
    if(ok){
      changeAnswers({...latest.current,[no]:letter});
      syncAnchor('q'+no);
      setNotice('');
    }else{
      const actual:Answers=attempt.read().answers;
      changeAnswers(actual);
      const conflict=letter&&no>=26&&no<=35&&Object.entries(actual).find(([n,v])=>Number(n)!==no&&v===letter);
      setNotice(conflict?'这个选项已用于第 '+conflict[0]+' 空。':(actual[no]||'')!==batch.expected?
        '另一窗口修改了此题，请核对后再选。':'选项未保存。请检查浏览器存储空间并重试。');
    }
    return ok;
  },[attempt,graded,locked,stale,changeAnswers]);

  const toggleFlag=useCallback(async(no:number)=>{
    if(graded||locked||stale)return;
    const ok=await attempt.exclusive(()=>attempt.flag(no,!attempt.readFlags().includes(no)));
    if(ok){setFlagged(attempt.readFlags());syncAnchor('q'+no);setNotice('');}
    else setNotice('标记未能保存，请检查浏览器存储空间。');
  },[attempt,graded,locked,stale]);
  const saveMessage=locked|| (stale?'其他窗口已更新或移除本卷。请先复制未保存的作答，再重新载入。':
    dirty?(dirty==='writing'?'作文':'翻译')+(issues[dirty]==='conflict'?'在另一窗口也有修改，请先选择保留哪一版。':'尚未保存，请先复制保留。'):
    notice||(timerFailed?'计时未能保存，请检查浏览器存储空间。':''));
  return {answers,drafts,flagged,changeDraft,pick,toggleFlag,saveMessage,setNotice,dirty,issues,resolveDraft,
    blocked:!!locked||stale,hasPending:()=>Object.keys(pending.current).length>0};
}

