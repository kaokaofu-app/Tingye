import {nextReviewDue} from './review-schedule.mjs';
import {dueAt} from './word-review.mjs';

export const skillOf=n=>n<=25?'听力':n<=35?'选词填空':n<=45?'长篇匹配':'仔细阅读';

// 判分口径以已提交的快照为准。各题重算后合计不一致，说明题库或记录曾改变，不能归因给学生。
export function analyzeAttempt(result, outline) {
  const keys=outline?.answers;
  if(!result?.answers||typeof keys!=='string'||![30,55].includes(keys.length)||!/^[A-Z]+$/.test(keys))return null;
  const parts=new Map();
  let right=0,wrong=0,blank=0;
  for(let i=0;i<keys.length;i++){
    const n=56-keys.length+i,type=skillOf(n);
    const part=parts.get(type)||{type,answered:0,correct:0,blank:0};
    const choice=result.answers[n<=25?'listening':'reading']?.[n]||'';
    if(choice===''){part.blank++;blank++;}
    else {
      if(typeof choice!=='string'||!/^[A-Z]$/.test(choice))return null;
      part.answered++;
      if(choice===keys[i]){part.correct++;right++;}else wrong++;
    }
    parts.set(type,part);
  }
  if(right!==result.right||wrong!==result.wrong||blank!==result.blank)return null;
  return [...parts.values()];
}

export function combineAttempts(sets) {
  const parts=new Map();
  let skipped=0;
  for(const set of sets){
    if(!set){skipped++;continue;}
    for(const group of set){
      const row=parts.get(group.type)||{type:group.type,answered:0,correct:0,blank:0};
      for(const name of ['answered','correct','blank'])row[name]+=group[name];
      parts.set(row.type,row);
    }
  }
  const rows=['听力','选词填空','长篇匹配','仔细阅读'].map(type=>parts.get(type)).filter(Boolean);
  // 不靠一道题就下结论。推荐时优先考虑当下仍未独立答对的错题。
  return {rows,skipped};
}

// 只预测确实已有下一次时间的条目，不假定用户明天完成多少题。日期按本机日历计算。
export function upcomingWork(rows, words, now=Date.now()) {
  const today=new Date(now);
  const days=Array.from({length:7},(_,i)=>{
    const d=new Date(today.getFullYear(),today.getMonth(),today.getDate()+i);
    return {date:d.getTime(),exercises:0,words:0};
  });
  const end=new Date(today.getFullYear(),today.getMonth(),today.getDate()+days.length).getTime();
  function add(stamp,field) {
    if(!Number.isFinite(stamp)||stamp<=now||stamp>=end)return;
    const slot=days.findIndex((_,i)=>stamp<(days[i+1]?.date||end));
    if(slot>=0)days[slot][field]++;
  }
  for(const row of rows)add(nextReviewDue(row),'exercises');
  for(const word of Object.values(words))add(dueAt(word),'words');
  return days;
}
