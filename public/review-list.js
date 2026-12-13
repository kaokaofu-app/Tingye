import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {practiceUrl} from './paper-attempt.js';
import {nextReviewDue,isReviewDue} from './review-schedule.mjs';
import {paperSource,examTerms,paperMatches} from './catalog.mjs';
import {skillOf} from './learning-metrics.mjs';

const subjectOf=skillOf;
const filterRows=(row,state)=>{
  if(state==='all')return true;
  if(state==='done')return row.done;
  if(state==='due')return row.done&&isReviewDue(row);
  return !row.done;
};
const date=time=>{
  const d=new Date(time);
  return (d.getMonth()+1)+' 月 '+d.getDate()+' 日';
};
export function reviewStatus(row) {
  const due=nextReviewDue(row);
  if(!row.done)return '待订正';
  if(!due)return row.review?.stage===5?'已完成复习':'已订正';
  return isReviewDue(row)?'到期复习':date(due)+'再练';
}
function editionOf(id,edition) {
  if(edition&&[4,6].includes(edition.level))return edition;
  // 目录暂不可用时，仍可按原卷 ID 查找本机订正。共用录音不能改变整卷的套号。
  const m=/^cet([46])-(\d{4})-(\d{2})-([123])(?:-full)?$/.exec(id);
  return m?{level:+m[1],year:+m[2],month:+m[3],set:+m[4]}:null;
}
const normal=s=>String(s).normalize('NFKC').toLowerCase().replace(/[’‘]/g,"'");
export function reviewSearch(query) {
  const raw=normal(query).trim();
  if(!raw)return ()=>true;
  const numbers=new Set();
  // 题号永远与题号比较，避免“第 2 题”命中标题中含有 2025 的整套试卷。
  const terms=examTerms(raw.replace(/第\s*(\d+)\s*题|\bq(?:uestion)?\.?\s*(\d+)\b|^(\d{1,2})$/g,(_,a,b,c)=>{
    numbers.add(Number(a||b||c));return ' ';
  }));
  const [number]=numbers;
  if(numbers.size>1||number!==undefined&&(!Number.isSafeInteger(number)||number<1))return ()=>false;
  const dateQuery=!terms.some(t=>/[a-z]/.test(t))||/\d\s*[年月]|20\d\d[./,\s_-]+\d/.test(raw);
  const fields=[],words=[];
  for(const t of terms){
    const field=/^(?:[四六]级|第[一二三]套)$/.test(t)||dateQuery&&/^(?:\d{1,2}|20\d{2})$/.test(t);
    (field?fields:words).push(t);
  }
  return row=>{
    if(number&&row.n!==number)return false;
    if(fields.length&&(!row.edition||!paperMatches(row.edition,fields)))return false;
    if(!words.length)return true;
    const text=normal([row.title,row.subject,row.q?.prompt,row.q?.material?.kind].join(' '));
    return words.every(term=>text.includes(term));
  };
}
export function joinReviewRows(corrected,lessons,library,catalog,outlines={}) {
  const byId=new Map(library.map(l=>[l.id,l])), byPaper=new Map(catalog.map(p=>[p.id,p]));
  const exams=corrected.map(row=>{
    const source=byPaper.get(row.paper);
    const item={...row,edition:editionOf(row.paper,source),subject:subjectOf(row.n),time:row.review?.lastAt||row.at||0};
    const prompt=outlines[row.paper]?.prompts?.[row.n];
    if(row.part==='reading'&&typeof prompt==='string')item.q={prompt};
    if(row.part==='listening'&&source){
      const l=byId.get(paperSource(source)),i=row.n-1;
      if(l?.questions?.[i])Object.assign(item,{l,q:l.questions[i],i});
    }
    return item;
  });
  const fromStudy=lessons.map(({l,i,q,a,done})=>({
    part:'listening',subject:'听力',n:q.paperNumber??q.originalNumber??i+1,
    title:l.title,edition:editionOf(l.parentPaperId||l.id),l,i,q,done,review:a.review,time:a.at||0,first:a.firstWrong>=0?'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[a.firstWrong]:''
  }));
  // 听力模考与整套卷是两次独立的作答。来源有明确标签，重练不会串改另一份成绩。
  return [...exams,...fromStudy].sort((a,b)=>b.time-a.time ||
    (b.paper||b.l.id).localeCompare(a.paper||a.l.id,'en') || a.n-b.n);
}
function rowMarkup(row,index) {
  const tag=row.paper?'整卷 · ':'';
  const title=row.q?.prompt || row.subject+' · 第 '+row.n+' 题';
  const state=row.done?'done':'open';
  const heading=tag+row.title+(row.q?' · 第 '+row.n+' 题':'');
  const ref=row.part==='reading'?
    `<a class="quiet" href="${practiceUrl(row.paper,'q'+row.n)}">回原卷</a>`:
    `<button class="quiet" type="button" data-source="${index}">${icon('wave',16)}听原句</button>`;
  return `<article class="book-row" data-record="${state}"><div>
    <div class="row-meta">${esc(heading)}</div>
    <h3${row.q?' lang="en"':''}>${esc(title)}</h3>
    <p>${row.first?'首次误选 '+esc(row.first):'首次漏答'}<span class="review-dot">·</span><span>${esc(reviewStatus(row))}</span></p></div>
    <div class="word-actions">${ref}<button class="soft-button" data-practice="${index}" type="button">${icon('repeat',17)}重做这题</button></div></article>`;
}
export function createReviewList({root,empty,begin,scheduleUpdate,print}) {
  let state='open',subject='',query='',limit=20,rows=[];
  function visible(){
    const matches=reviewSearch(query);
    return rows.filter(v=>filterRows(v,state)&&(!subject||subject===v.subject)&&matches(v));
  }
  function paint(){
    const sorted=visible();
    const body=root.querySelector('[data-review-list]');
    if(!body)return;
    const narrow=query.trim()||subject;
    const hint=narrow?'没有匹配的错题':state==='due'?'今天没有到期的复习':state==='done'?'还没有已订正的题':state==='open'?'没有待订正的题':'错题本里还没有题目';
    const detail=narrow?'试试其他关键词，或清除筛选。':state==='due'?'独立答对后，在第 1、3、5、7 天回来巩固。':'交卷后，误选和漏答的题会出现在这里。';
    body.innerHTML=sorted.length?'<div class="book-list">'+sorted.slice(0,limit).map(rowMarkup).join('')+'</div>'+
      (sorted.length>limit?'<button class="quiet" data-more type="button">再显示 '+Math.min(20,sorted.length-limit)+' 题</button>':''):
      empty(hint,detail,narrow?'<button type="button" class="outline" data-clear>清除筛选</button>':rows.length?'<button type="button" class="outline" data-state="all">查看全部</button>':'');
    const count=root.querySelector('[data-review-count]');
    count.textContent=sorted.length+' 题';
    const head=root.querySelector('[data-first]');
    head.hidden=!sorted.length;
    // 打印取整个筛选结果，不能只取首次渲染出来的二十条。
    const handout=root.querySelector('[data-print-retry]');
    handout.hidden=!sorted.length||!print;
    handout.onclick=()=>{if(!handout.hidden)print(sorted,handout);};
    body.onclick=event=>{
      const button=event.target.closest('button');
      if(!button)return;
      if(button.hasAttribute('data-clear')){subject='';query='';show(rows);return;}
      if(button.hasAttribute('data-more')){limit+=20;paint();body.querySelector('[data-practice="'+(limit-20)+'"]')?.focus();return;}
      if(button.dataset.state){setFilter(button.dataset.state);return;}
      const ref=button.dataset.source;
      const row=sorted[Number(ref??button.dataset.practice)];
      if(row)begin(row,sorted,ref!=null);
    };
    head.onclick=()=>{if(sorted.length)begin(sorted[0],sorted,false);};
  }
  function setFilter(next){state=next;limit=20;show(rows);root.querySelector('[data-state="'+state+'"]')?.focus({preventScroll:true});}
  function show(data,preferred) {
    rows=data;
    const now=Date.now();
    let next=Infinity;
    for(const row of rows){
      const at=nextReviewDue(row);
      if(at>now&&at<next)next=at;
    }
    scheduleUpdate?.(Number.isFinite(next)?next:null);
    if(preferred){
      const [mode,type='']=preferred.split(':');
      state=mode;subject=type;query='';limit=20;
    }
    // 还没有任何记录时，四个全为零的标签和筛选器没有意义，直接给出下一步。
    if(!rows.length){
      state='open';query='';subject='';limit=20;
      root.innerHTML=`<section class="wordbook-empty study-in"><span class="learn-emblem">${icon('mistakes',25)}</span>
        <h2>从第一道错题开始</h2><p>答错或漏答的题会收在这里。听力能直接回到原句，阅读能重新看原文作答。</p>
        <div class="learn-actions"><button class="primary" data-act="go-studio" type="button">${icon('studio',18)}去精听</button>
        ${document.documentElement.dataset.publicEdition==='open'?'':'<a class="quiet" href="#papers">选择真题 '+icon('right',16)+'</a>'}</div></section>`;
      return;
    }
    const options=['听力','选词填空','长篇匹配','仔细阅读'];
    const tabs=[['open','待订正'],['due','到期复习'],['done','已订正'],['all','全部']];
    root.innerHTML=`<div class="learn-tabs book-tabs" role="group" aria-label="订正状态">${tabs.map(([value,label])=>
      '<button type="button" class="chip '+(value===state?'active':'')+'" data-state="'+value+'" aria-pressed="'+(state===value)+'">'+label+' <span>'+rows.filter(r=>filterRows(r,value)).length+'</span></button>').join('')}</div>
      <div class="learn-toolbar">
        <label class="learn-search">${icon('search',17)}<input data-review-search type="search" aria-label="搜索错题" value="${esc(query)}" placeholder="搜索考期、题号或英文题干"></label>
        <select class="filter" aria-label="筛选错题题型" data-subject><option value="">全部题型</option>${options.map(v=>'<option '+(v===subject?'selected':'')+'>'+v+'</option>').join('')}</select>
        <small data-review-count role="status"></small>
        <button type="button" class="quiet" data-print-retry>打印重练卷</button>
        <button class="primary" type="button" data-first>开始重练 ${icon('right',16)}</button>
      </div><div data-review-list></div>`;
    const search=root.querySelector('[data-review-search]');
    root.querySelector('.book-tabs').onclick=e=>{const b=e.target.closest('[data-state]');if(b)setFilter(b.dataset.state);};
    search.oninput=()=>{query=search.value;limit=20;paint();};
    root.querySelector('[data-subject]').onchange=e=>{subject=e.target.value;limit=20;paint();};
    paint();
  }
  return {show};
}
