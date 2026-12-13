import {label,memory,practiceUrl,paperProgress} from './paper-attempt.js';
import {examTerms, paperMatches, setName, paperDetail} from './catalog.mjs';
import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {formatTime} from './player.js';

// 记住本次筛选。浏览器前进、后退恢复所在考期；从其他模块返回也不用重新搜。
const filters={level:'',year:'',state:'',search:''};
// 试两题和整卷是两个独立入口。新用户直接进 90 秒的四级真题，回访学生接着自己的位置。
function listeningShortcut(state){
  const resume=Boolean(state);
  const stamp=Number.isFinite(state?.position)&&state.position>0?formatTime(state.position):'';
  return `<a class="listen-shortcut" href="#studio">${icon('studio',18)}
    <span>${resume?'继续精听':'先听两题'}<small>${resume?stamp:'01:30'}</small></span>${icon('right',15)}</a>`;
}
function resumeLink(rows,stats,querying) {
  const recent=memory('tingye.paper.last').split('/')[0];
  const matching=rows.filter(p=>!p.unavailable);
  const active=matching.filter(p=>stats.get(p.id)?.status==='active');
  const last=matching.find(p=>p.id===recent);
  const row=active.find(p=>p.id===recent)||active.sort((a,b)=>stats.get(b.id).updatedAt-stats.get(a.id).updatedAt)[0]||
    last||matching.find(p=>p.hasListening!==false)||matching[0];
  if(!row)return '<div class="resume-none"><span>'+icon('search',22)+'</span><strong>没有匹配的试卷</strong><p>试试更换年份、级别或搜索词。</p></div>';
  const info=stats.get(row.id), submitted=info?.status==='submitted', started=info?.status==='active';
  const detail=paperDetail(info);
  const meta=[submitted?'已交卷':started?'上次练到':querying?'符合筛选':'最新真题',detail||(row.hasListening===false?'不含听力':'含原声听力')];
  return `<a class="resume-paper" href="${practiceUrl(row.id)}">
      <span class="paper-cover" aria-hidden="true"><span>CET</span><b>${row.level}</b></span>
      <span class="resume-copy"><small>${meta.join(' · ')}</small><strong><span>${row.year} 年 ${row.month} 月</span><span>${row.level===4?'四':'六'}级 · ${setName(row.set)}</span></strong></span>
      <span class="resume-action">${submitted?'查看成绩':started?'继续练习':'开始练习'} ${icon('right',16)}</span></a>`;
}
function paperLink(p,info) {
  const noAudio=p.hasListening===false, done=info?.status==='submitted', active=info?.status==='active';
  const state=p.unavailable?'暂不可用':done?'已交卷':active?(info.answered?info.answered+' / '+info.total:'有进度'):'';
  const audio=noAudio?'无听力':p.material&&p.material!==p.id?'与'+setName(Number(p.material.slice(-1)))+'共用听力':'含听力';
  const title=[label(p),audio,state,paperDetail(info)].filter(Boolean).join('，');
  const details=[state,noAudio?'无听力':''].filter(Boolean);
  if(p.unavailable)return '<span class="paper-missing" aria-disabled="true">'+setName(p.set)+' · 暂不可用</span>';
  const badge=done?icon('check',14):active?'<i aria-hidden="true"></i>':'';
  return `<a class="volume-link" data-progress="${done?'done':active?'active':'new'}" href="${practiceUrl(p.id)}" aria-label="${esc(title)}" title="${esc(title)}">
    <span>${badge}${setName(p.set)}</span>${details.length?'<small>'+details.join(' · ')+'</small>':''}</a>`;
}
function period(month,rows,stats){
  return `<div class="issue"><h3>${month} 月</h3><div>${[4,6].map(level=>{
    const group=rows.filter(p=>p.level===level);
    return group.length?`<div class="paper-series"><strong>${level===4?'四':'六'}级</strong>${group.map(p=>paperLink(p,stats.get(p.id))).join('')}</div>`:'';
  }).join('')}</div></div>`;
}

export function renderPaperDirectory(root,rows,signal,lastListening=()=>null) {
  if (!rows.length) {
    root.innerHTML='<div class="empty"><h1>历年真题</h1><p>当前题库开放原声专项练习。</p><a class="soft-button" href="#bank">进入听力专项</a></div>';
    return;
  }
  let stats=paperProgress(rows);
  const years=[...new Set(rows.map(p=>p.year))];
  const withAudio=rows.filter(p=>p.hasListening===true).length;
  const control=(name,aria,choices)=>'<select aria-label="'+aria+'" data-filter="'+name+'">'+choices.map(([value,text])=>'<option value="'+value+'">'+text+'</option>').join('')+'</select>';
  root.innerHTML=`<div class="paper-library archive-home study-in">
    <header class="paper-library-head">
      <div class="paper-intro"><div class="archive-lead"><h1>历年真题</h1><p>${rows.length} 套试卷${withAudio?' · '+withAudio+' 套含听力':''}</p>
        <a href="#papers/mine" class="mine-entry">${icon('plus',16)}导入自己的题库</a></div>
        <div class="listen-intro">${listeningShortcut(lastListening())}</div>
      </div>
      <div class="archive-resume"></div>
    </header>
    <div class="archive-tools">
      <label class="archive-search">${icon('search',18)}<input type="search" aria-label="搜索历年真题" value="${esc(filters.search)}" placeholder="搜索考期、级别或套卷"></label>
      <div class="paper-filter">
        ${control('level','筛选级别',[['','四六级'],[4,'四级'],[6,'六级']])}
        ${control('year','筛选年份',[['','全部年份'],...years.map(y=>[y,y+' 年'])])}
        ${control('state','筛选进度或听力',[['','全部试卷'],['active','进行中'],['submitted','已交卷'],['new','未开始'],['audio','含听力'],['silent','无听力']])}
      </div>
    </div>
    <div class="archive-meta"><span class="paper-count" role="status"></span><button type="button" class="quiet" data-reset>清除筛选</button></div>
    <div class="catalog-results"></div>
  </div>`;
  const search=root.querySelector('.archive-search input');
  const controls=root.querySelectorAll('[data-filter]');
  const reset=root.querySelector('[data-reset]');
  let lastCard='';
  function results() {
    const terms=examTerms(filters.search), {level,year,state}=filters;
    const filtered=rows.filter(p=>{
      if (level && p.level!==Number(level) || year && p.year!==Number(year)) return false;
      if (state==='audio'||state==='silent') { if (p.hasListening!==(state==='audio')) return false; }
      else if (state && stats.get(p.id)?.status!==state) return false;
      return paperMatches(p,terms);
    });
    // 年份只标一次。筛选与搜索共用同一份考期列表，避免出现空的月份。
    const dates=new Map();
    for(const p of filtered){
      if(!dates.has(p.year))dates.set(p.year,new Map());
      const months=dates.get(p.year);
      if(!months.has(p.month))months.set(p.month,[]);
      months.get(p.month).push(p);
    }
    // 推荐卷和下方的结果共用同一次筛选，避免搜旧卷后“开始练习”还跳进最新卷。
    const querying=Boolean(terms.length||level||year||state);
    const resume=root.querySelector('.archive-resume');
    const card=resumeLink(filtered,stats,querying);
    if(lastCard!==card){
      const focused=resume.contains(document.activeElement);
      resume.innerHTML=card;lastCard=card;
      if(focused)(resume.querySelector('a')||search).focus({preventScroll:true});
    }
    reset.parentElement.hidden=!querying;
    root.querySelector('.paper-count').textContent=querying?'找到 '+filtered.length+' 套试卷':'';
    const items=[...dates].map(([year,months])=>{
      // 计数随当前筛选结果显示，仍由原有目录决定套卷和顺序。
      const total=Array.from(months.values()).reduce((sum,group)=>sum+group.length,0);
      return `<section class="catalog-year" aria-label="${year} 年真题"><h2><span>${year}<small>年</small></span><span class="year-total">${total} 套</span></h2><div class="year-periods">${[...months].map(([month,group])=>period(month,group,stats)).join('')}</div></section>`;
    }).join('');
    root.querySelector('.catalog-results').innerHTML=items;
  }
  function refresh(){
    for (const s of controls) s.value=filters[s.dataset.filter];
    results();
  }
  search.oninput=()=>{filters.search=search.value;results();};
  for (const s of controls) s.onchange=()=>{filters[s.dataset.filter]=s.value;refresh();};
  reset.onclick=()=>{
    for(const k of Object.keys(filters))filters[k]='';
    search.value='';refresh();search.focus();
  };
  let timer;
  function update(){
    if (signal.aborted) return;
    stats=paperProgress(rows);refresh();
  }
  window.addEventListener('pageshow',e=>{if(e.persisted)update();},{signal});
  window.addEventListener('storage',e=>{
    if (e.key===null||e.key==='tingye.study.v1') {
      // 由主入口先合并另一页的进度，避免目录出现过期的试听时长。
      const intro=root.querySelector('.listen-intro');
      if(intro&&!intro.contains(document.activeElement))intro.innerHTML=listeningShortcut(lastListening());
    }
    if (e.key&&!e.key.startsWith('tingye.paper.')) return;
    clearTimeout(timer);timer=setTimeout(update,120);
  },{signal});
  results();
}
