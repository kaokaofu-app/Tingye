import {examTerms,paperMatches,setName,listPapers} from './catalog.mjs';
import {skillHistory,skillParts,skillPrefix} from './skill-state.mjs';
import {icon} from './icons.js';
import {escapeHtml as esc} from './html.js';

const modes={cloze:'选词填空',match:'长篇匹配',read:'仔细阅读',writing:'写作',translation:'翻译'};
const initial={mode:'read',level:'',state:'',query:'',hide:false,merge:true};
const view={...initial,limit:18};
let index;
export async function skillRows(){
  // 索引只有考期、篇幅与题材，不包含答案。先选一篇，才加载对应的原卷。
  index??=Promise.all([listPapers(),fetch('/api/papers/skills',{signal:AbortSignal.timeout(15000)})])
    .then(async([papers,response])=>{
      if(!response.ok)throw Error();
      const sections=await response.json(),rows=[];
      for(const p of papers){
        if(p.unavailable||!Array.isArray(sections[p.id]))continue;
        for(const s of sections[p.id]){
          if(!Object.hasOwn(skillParts,s?.part)||!/^[0-9a-f]{20}$/.test(s.key))continue;
          const mode=s.part.startsWith('read')?'read':s.part;
          const name=p.id+'.'+s.part;
          rows.push({...s,p,name,mode,path:'#skills/'+p.id+'/'+s.part,
            label:p.year+' 年 '+p.month+' 月 · '+(p.level===4?'四级':'六级')+' · '+setName(p.set)});
        }
      }
      return {rows,total:papers.filter(p=>!p.unavailable).length};
    }).catch(e=>{index=undefined;throw e;});
  return index;
}

function phase(record){
  if(record?.submittedAt)return 'done';
  if(record&&(record.draft.trim()||Object.keys(record.answers).length))return 'active';
  return 'new';
}
function sortedGroup(rows){
  // 共享原文的卷仍有各自的题号和记录。优先给出未完成的草稿，避免继续时跳错套卷。
  const rank={active:0,done:1,new:2};
  return rows.slice().sort((a,b)=>rank[a.phase]-rank[b.phase]||(b.record?.updatedAt||0)-(a.record?.updatedAt||0));
}
export function filterSkills(rows,records,options){
  const {mode,query,state,level,merge}=options;
  const search=examTerms(query);
  const matches=rows.filter(row=>mode===row.mode&&(!level||row.p.level===Number(level))&&
     search.every(term=>paperMatches(row.p,[term])||(row.title||'').toLowerCase().includes(term)||skillParts[row.part].name.includes(term)));
  const groups=new Map();
  for(const row of matches){
    const record=records.get(row.name),key=merge?row.key:row.name;
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push({...row,record,phase:phase(record)});
  }
  const output=[];
  for(const list of groups.values()){
    const sorted=sortedGroup(list);
    if(state==='new'&&sorted.some(r=>r.phase!=='new'))continue;
    const available=state?sorted.filter(r=>r.phase===state):sorted;
    if(available.length)output.push(available);
  }
  return output;
}
const badge=(n,max)=>n+' / '+max;
function entry(row,hide){
  const {p,part,phase,record}=row,{name,from,to}=skillParts[part];
  const source=row.label+(row.mode==='read'?' · '+(part==='read1'?'第一篇':'第二篇'):'');
  const title=hide||!row.title?source:row.title;
  const label=hide||!row.title?name:source;
  const count=from?(to-from+1)+' 题'+(row.count?' · 约 '+row.count+' 词':''):
    part==='writing'?'作文':row.count?'约 '+row.count+' 字':'翻译';
  const action=phase==='active'?'继续练习':phase==='done'?'查看结果':'开始练习';
  const score=phase==='done'&&from?'答对 '+badge(record.right,to-from+1):phase==='active'?
    from?'已答 '+badge(Object.keys(record.answers).length,to-from+1):'已存草稿':count;
  return `<a class="sk-item" href="${row.path}" data-stage="${phase}">
    <span class="sk-level" aria-label="${p.level===4?'英语四级':'英语六级'}">CET${p.level}</span>
    <span class="sk-main"><strong>${esc(title)}</strong><small>${esc(label)}</small></span>
    <span class="sk-size">${esc(score)}</span><span class="sk-go">${action}${icon('right',15)}</span></a>`;
}

export async function showSkillCatalog({root,signal,toast,mode}){
  const {rows,total}=await skillRows();
  if(signal.aborted)return;
  if(Object.hasOwn(modes,mode))Object.assign(view,{...initial,mode,limit:18});
  function records(){
    try{return skillHistory(localStorage);}
    catch{toast('当前浏览器无法读取专项记录。');return new Map();}
  }
  let progress=records(),matches=[];
  const tabButtons=Object.entries(modes).map(([key,title])=>
    `<button type="button" class="chip" data-mode="${key}">${title}</button>`).join('');
  root.innerHTML=`<div class="sk-home study-in">
    <header class="sk-head"><div><h1>读写专项</h1><p>每次练一篇，单独保存进度，不影响整卷。</p></div>
      <a class="sk-reader" href="#reader">${icon('file',17)}本地精读</a></header>
    <div class="learn-tabs sk-modes" role="group" aria-label="专项题型">${tabButtons}</div>
    <div class="sk-filter">
      <label class="learn-search">${icon('search',17)}<input class="sk-query" type="search" maxlength="120" aria-label="搜索读写专项" placeholder="搜考期或主题，如 2025 环境"></label>
      <select aria-label="专项级别" data-level><option value="">四六级</option><option value="4">四级</option><option value="6">六级</option></select>
      <select aria-label="专项进度" data-state><option value="">全部进度</option><option value="new">未练习</option><option value="active">进行中</option><option value="done">已完成</option></select>
      <button class="primary" type="button" data-pick>随机一篇</button>
    </div>
    <div class="sk-options"><span role="status"></span><label><input type="checkbox" data-merge>合并相同材料</label>
      <label><input type="checkbox" data-hide>隐藏主题</label></div>
    ${rows.length<total*6?'<p class="learning-warning" role="alert">部分材料暂时无法载入，刷新后可以重试。</p>':''}
    <div class="sk-rows"></div><button type="button" class="quiet sk-more" hidden>再显示 18 篇</button></div>`;
  const $=sel=>root.querySelector(sel),host=$('.sk-rows'),more=$('.sk-more'),pick=$('[data-pick]');
  const fields={query:$('.sk-query'),state:$('[data-state]'),level:$('[data-level]'),merge:$('[data-merge]'),hide:$('[data-hide]')};
  function fill(){for(const [key,el] of Object.entries(fields))el[el.type==='checkbox'?'checked':'value']=view[key];}
  function paint(reset=false){
    if(signal.aborted)return;
    if(reset)view.limit=18;
    matches=filterSkills(rows,progress,view);
    for(const b of root.querySelectorAll('.sk-modes button')){
      const chosen=b.dataset.mode===view.mode;
      b.setAttribute('aria-pressed',String(chosen));b.classList.toggle('active',chosen);
    }
    $('.sk-options [role=status]').textContent=matches.length+' 篇';
    pick.disabled=!matches.length;
    pick.title=!view.state?'优先选没练过的材料':'从筛选结果中抽一篇';
    more.hidden=matches.length<=view.limit;
    more.textContent='再显示 '+Math.min(18,Math.max(0,matches.length-view.limit))+' 篇';
    host.innerHTML=matches.length?matches.slice(0,view.limit).map(([row,...others])=>
      `<article>${entry(row,view.hide)}${others.length?
      '<details><summary>相同材料的其他套卷 · '+others.length+'</summary>'+others.map(r=>entry(r,view.hide)).join('')+'</details>':''}</article>`).join(''):
      '<div class="wordbook-empty"><h2>没有符合条件的材料</h2><button type="button" class="outline" data-reset>清除筛选</button></div>';
  }
  $('.sk-modes').onclick=e=>{const b=e.target.closest('button');if(b){view.mode=b.dataset.mode;paint(true);}};
  for(const [key,el] of Object.entries(fields)){
    el.addEventListener(el.type==='search'?'input':'change',()=>{
      view[key]=el.type==='checkbox'?el.checked:el.value;
      paint(true);
    });
  }
  pick.onclick=()=>{
    const fresh=matches.filter(group=>group.every(row=>row.phase==='new'));
    const pool=fresh.length?fresh:matches;
    if(pool.length)location.hash=pool[Math.floor(Math.random()*pool.length)][0].path;
  };
  more.onclick=()=>{const index=view.limit;view.limit+=18;paint();host.children[index]?.querySelector('a')?.focus();};
  host.onclick=e=>{if(e.target.closest('[data-reset]')){Object.assign(view,{...initial,mode:view.mode});fill();paint(true);fields.query.focus();}};
  window.addEventListener('storage',e=>{if(!e.key||e.key.startsWith(skillPrefix)){progress=records();paint();}},{signal});
  window.addEventListener('pageshow',e=>{if(e.persisted){progress=records();paint();}},{signal});
  fill();paint();
}
