// 只在第一次翻面时加载算法，列表按持久化的到期时间筛选，不为每个词创建调度器。
let engine;
async function scheduler() {
  engine ??= import('./vendor/fsrs-6.0.1.mjs')
    .then(({DefaultScheduler})=>DefaultScheduler({
      version:'FSRS-7', desiredRetention:.92, enableFuzz:false, maximumInterval:90
    })).catch(error=>{engine=null;throw error;});
  return engine;
}
const minutes=60000, hours=minutes*60;
export const wordKey = term => String(term).trim().toLocaleLowerCase('en');
// 预览以后可能有别的窗口收藏了同一个词。写入时再合并，保留既有来源、释义和复习历史。
export function mergeWords(current,entries,at=Date.now()){
  if(!Array.isArray(entries)||entries.length>5000)throw Error('每次最多导入 5000 个词。');
  const next={...current};
  let added=0,skipped=0;
  for(const entry of entries){
    const term=typeof entry?.term==='string'?entry.term.trim():'';
    const meaning=typeof entry?.meaning==='string'?entry.meaning.trim():'';
    const key=wordKey(term);
    if(!term||term.length>120||!meaning||meaning.length>240||/[\0\r\n]/.test(term)||meaning.includes('\0')||
       ['__proto__','constructor','prototype'].includes(key)){
      throw Error('有词条格式不正确，请在预览中核对生词和释义。');
    }
    if(Object.hasOwn(next,key)){skipped++;continue;}
    next[key]={term,meaning,lessonId:'',lessonTitle:'',lineId:'',at};added++;
  }
  if(Object.keys(next).length>30000)throw Error('导入后将超过 30000 个词，请分批整理后再导入。');
  return {next,added,skipped};
}
export function orderedWords(words) {
  return Object.values(words).filter(w=>typeof w?.term==='string'&&w.term.trim())
    .sort((a,b)=>(b.at||0)-(a.at||0));
}
export function dueAt(word) {
  const due=Date.parse(word?.review?.dueAt);
  return Number.isFinite(due)?due:0;
}
export function dueWords(rows,now=Date.now()) {
  return rows.filter(w=>dueAt(w)<=now).sort((a,b)=>{
    // 到期旧词优先，避免每天新收藏的词把应该复习的词挤到后面。
    const aDue=dueAt(a),bDue=dueAt(b);
    return (aDue||Infinity)-(bDue||Infinity) || (a.at||0)-(b.at||0);
  });
}
export function intervalText(date,now=Date.now()) {
  const ms=+date-now;
  if(ms<=0)return '已到期';
  if(ms<hours)return Math.max(1,Math.round(ms/minutes))+' 分钟后';
  if(ms<24*hours)return Math.round(ms/hours)+' 小时后';
  return Math.max(1,Math.round(ms/(24*hours)))+' 天后';
}
function newId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  // 局域网配对为 HTTP，仍允许生成仅在本机区分词条的随机 ID。
  return [...crypto.getRandomValues(new Uint8Array(16))].map(n=>n.toString(16).padStart(2,'0')).join('');
}
export async function wordRatings(word, time=Date.now()) {
  const s=await scheduler(),now=new Date(time);
  let card;
  if(word.review) {
    // JSON 往返后时间会变成字符串，必须按引擎的要求恢复 Date。损坏状态不静默归零。
    const last=word.review.lastReviewAt;
    card={...word.review,dueAt:new Date(word.review.dueAt),lastReviewAt:last?new Date(last):null};
    if(!Number.isFinite(+card.dueAt)||!Number.isFinite(+card.lastReviewAt))throw Error('复习日期无效');
    if(card.lastReviewAt>now)throw Error('本机时间早于上次复习，请检查系统时间。');
  } else card=s.newCard({now,cardId:newId()});
  return Array.from(s.preview({card,now}),({grade,card:next})=>({
    grade,name:['','忘了','吃力','记住了','很熟'][grade],
    interval:intervalText(next.dueAt,time),card:JSON.parse(JSON.stringify(next))
  }));
}
export function wordsCsv(words) {
  // CSV 加引号仍可能被电子表格按公式执行。只在导出副本中处理，不污染生词释义。
  function quote(value) {
    let text=String(value??'');
    if(/^[\s\0\u200B-\u200F\uFEFF]*[=+\-@＝＋－＠]/u.test(text)||/^[\r\n\t]/.test(text))text="'"+text;
    return '"'+text.replace(/"/g,'""')+'"';
  }
  return '\ufeff'+['英文,释义',...words.map(w=>quote(w.term)+','+quote(w.meaning))].join('\r\n');
}
