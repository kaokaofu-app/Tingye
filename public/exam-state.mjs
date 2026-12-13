// 旧成绩和进行中的计时共用一个入口，必须按题库中的实际题数与选项范围校验。
// 缺失的可选标记不会影响旧成绩；不可信的计时与答案不能让整站永久锁在考场中。
const time=value=>Number.isSafeInteger(value) && value>0 && value<=8.64e15;
export function validExam(value,paper,now=Date.now()) {
  if (!value || !paper?.exam || !Array.isArray(paper.questions) || !paper.questions.length ||
      value.paperId!==paper.id || typeof value.id!=='string' || !value.id || value.id.length>160 ||
      !Array.isArray(value.choices) || value.choices.length!==paper.questions.length ||
      !value.choices.every((v,i)=>v===null || (Number.isInteger(v)&&v>=0&&v<
        (paper.questions[i].options?.length??paper.questions[i].optionCount))))return false;
  if(value.flags!=null&&(!Array.isArray(value.flags)||value.flags.length!==value.choices.length||
    !value.flags.every(v=>typeof v==='boolean')))return false;
  if(value.status==='done')return time(value.finishedAt);
  if(value.status==='cancelled')return true;
  if(value.status!=='active')return false;
  if(value.startedAt===0&&value.endsAt===0)return true;
  const duration=Math.max(Math.round(paper.exam.minutes*60),Math.ceil(paper.audio.duration));
  return time(value.startedAt)&&time(value.endsAt)&&value.startedAt<=now+300000&&
    value.endsAt>value.startedAt&&value.endsAt-value.startedAt<=(duration+60)*1000&&
    (value.heardTo==null||Number.isFinite(value.heardTo)&&value.heardTo>=0&&value.heardTo<=paper.audio.duration+60);
}

// 写归档成功后浏览器可能在清掉旧的 active 指针前被关闭。各入口对同一场次必须得出相同结论。
export function completedAttempt(current, archived, paper) {
  return current?.status==='active' && archived?.status==='done' && archived.id===current.id &&
    archived.paperId===current.paperId && validExam(archived,paper);
}

// 写入完成态时释放只在考试期间使用的字段。浏览器仅剩少量空间时也尽量能结束本场。
export function finishedExam(current, reason, now=Date.now()) {
  const expired = current.endsAt > 0 && now>=current.endsAt;
  const result={id:current.id,paperId:current.paperId,status:'done',choices:current.choices,
    finishedAt:expired?current.endsAt:now,reason:expired?'time':reason};
  if(current.flags?.some(Boolean))result.flags=current.flags;
  return result;
}
