import {completedAttempt,validExam} from '../../public/exam-state.mjs';

// 整卷是独立页面，可能比模考先打开。初次发现活动记录就暂停，核对实际题数时绝不先显示成绩。
const key='tingye.exam.v1';
const resultPrefix='tingye.exam.result.v1.';
type Timing={id:string;exam:{minutes:number};audio:{duration:number};questions:{optionCount:number}[]};
let index:Map<string,Timing>|undefined;
let inflight=false;
let locked=false;
let refresh:()=>void=()=>{};
let lastValue:string|null=null;
export const lockEvent='tingye:practice-lock';
export const practiceLocked=()=>locked;
export function allowEdit(){
  // 点击时另一标签可能刚刚开考，storage 消息尚未送达。写答案和交卷前再检查一次本地指针。
  try{if(localStorage.getItem(key)!==lastValue)refresh();}catch{ /* 存储不可用时沿用本页状态。 */ }
  return !locked;
}

function snapshot(){
  try{
    lastValue=localStorage.getItem(key);
    const current=lastValue?JSON.parse(lastValue):null;
    if(current?.status!=='active'||typeof current.paperId!=='string'||!current.paperId ||
      typeof current.id!=='string'||!current.id||!Array.isArray(current.choices)||!current.choices.length)return null;
    return current;
  }catch{return null;}
}

export function installPracticeLock(open:()=>void) {
  const gate=document.querySelector<HTMLElement>('[data-practice-exam-lock]')!;
  const main=document.querySelector('main')!;
  const title=gate.querySelector('h1')!;
  const message=gate.querySelector('p')!;
  const retry=gate.querySelector('button')!;
  const normal=message.textContent;
  let y=0,started=false;
  let focus:HTMLElement|null=null;

  function change(next:boolean) {
    if(next!==locked){
      locked=next;
      document.body.classList.toggle('exam-in-progress',next);
      if(next){
        // 关闭顶层弹窗和跨域研习室，不能仅用一个遮罩盖住可操作的原页面。
        document.dispatchEvent(new Event('tingye:exam-lock'));
        for(const dialog of main.querySelectorAll('dialog[open]'))(dialog as HTMLDialogElement).close();
        for(const media of main.querySelectorAll('audio,video'))(media as HTMLMediaElement).pause();
        y=window.scrollY;
        focus=document.activeElement instanceof HTMLElement&&main.contains(document.activeElement)?document.activeElement:null;
      }
      main.inert=next;
      main.hidden=next;
      gate.hidden=!next;
      document.dispatchEvent(new Event(lockEvent));
      if(next){
        window.scrollTo({top:0,behavior:'instant'});
        title.focus({preventScroll:true});
      }else{
        window.scrollTo({top:y,behavior:'instant'});
        (focus?.isConnected?focus:main).focus({preventScroll:true});
      }
    }
    if(!locked&&!started){
      started=true;
      open();
    }
  }

  async function resolveIndex() {
    if(inflight)return;
    inflight=true;
    retry.hidden=true;
    message.textContent='正在核对模考状态，整卷练习已暂停。';
    try{
      const response=await fetch('/api/library?view=timing',{signal:AbortSignal.timeout(10000)});
      if(!response.ok)throw Error();
      const rows:Timing[]=await response.json();
      if(!Array.isArray(rows))throw Error();
      index=new Map(rows.map(row=>[row.id,row]));
      refresh();
    }catch{
      message.textContent='暂时无法核对模考状态。可以先返回模考，也可以联网后重新检查。';
      retry.hidden=false;
    }finally{inflight=false;}
  }

  refresh=()=>{
    const current=snapshot();
    if(!current)return change(false);
    if(!index){
      change(true);void resolveIndex();return;
    }
    const paper=index.get(current.paperId);
    let archived=null;
    try{archived=JSON.parse(localStorage.getItem(resultPrefix+current.paperId)||'null');}catch{}
    message.textContent=normal;
    // 本页不代替考场交卷或改写成绩。旧版异常数据和已完成归档不锁住无关的练习。
    change(Boolean(paper && validExam(current,paper) && !completedAttempt(current,archived,paper)));
  };
  window.addEventListener('storage',event=>{
    if(event.key===key||event.key===null||event.key.startsWith(resultPrefix))refresh();
  });
  window.addEventListener('pageshow',refresh);
  window.addEventListener('online',refresh);
  document.addEventListener('visibilitychange',refresh);
  retry.addEventListener('click',refresh);
  refresh();
}
