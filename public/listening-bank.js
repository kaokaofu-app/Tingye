import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {formatTime} from './player.js';
import {materialName,materialRange} from './exam-sections.mjs';
import {listeningResults,materialTypes} from './listening-index.mjs';
import {listeningProgress,windowsOf,windowOf,playTime} from './study-units.mjs';

// 限定时长后，把整卷展开为能独立播放的材料。只有真实音频的起止点均可用才可入选。
export function filteredListening(library,criteria,lessons={}){
  const limit=Number(criteria.seconds)||0;
  const matches=listeningResults(library,criteria);
  const candidates=matches.flatMap(row=>{
    if(Number.isInteger(row.index))return [{...row,unit:windowOf(row.l,row.index)}];
    if(!limit||!row.l.exam)return [row];
    return windowsOf(row.l).map(unit=>({...row,unit,index:unit.from-1,material:row.l.questions[unit.from-1].material}));
  });
  const found=[];
  for(const row of candidates){
    const duration=row.unit?playTime(row.unit):row.l.audio.duration;
    if(limit&&(!Number.isFinite(duration)||duration<=0||duration>limit))continue;
    const stats=listeningProgress(lessons,row.l,row.unit);
    if(criteria.unfinished&&stats.total===stats.checked)continue;
    found.push({...row,duration,stats});
  }
  return found;
}

const defaults=()=>({search:'',group:'',type:'',material:'',seconds:0,unfinished:false});
const state=defaults();
const choice=(value,label,current)=>'<option value="'+esc(String(value))+'"'+(String(value)===String(current)?' selected':'')+'>'+esc(label)+'</option>';
function status({total,drafts,chosen,correct,checked}){
  if(checked===total)return '已完成 · 答对 '+correct+' / '+total;
  return [checked?'已核对 '+checked+' / '+total:total+' 题',drafts&&chosen?drafts+' 题待核对':''].filter(Boolean).join(' · ');
}
function lessonRow(row,saved,button){
  const {l,title,index,material,prompt,unit,duration,stats}=row;
  const pointed=Number.isInteger(index);
  const attrs='data-lesson="'+esc(l.id)+'"'+(pointed?' data-index="'+index+'"':'');
  const exam=l.exam&&!pointed?button('open-exam','整卷模考','','quiet',attrs):'';
  const before=saved.lessons[l.id];
  const started=stats.chosen||before?.position>0;
  const label=unit?'精听本篇':pointed?'定位精听':stats.checked===stats.total?'回听':'继续精听';
  const study=button('open-lesson',!pointed&&!started?'进入精听':label,'studio','soft-button',attrs);
  const description=material?materialName(material)+' · '+materialRange(material):l.exam?'整卷原声':l.subtitle||l.type;
  const length=Number.isFinite(duration)?' · '+formatTime(Math.ceil(duration)):'';
  const stamp=before?.position;
  const date=stamp>.1&&stamp<l.audio.duration&&!pointed?' · 听至 '+formatTime(stamp):'';
  const summary=pointed&&!unit?'':status(stats);
  const known=stats.checked===stats.total;
  return `<article class="lesson-card">
    <div class="lesson-name"><h2>${esc(title)}</h2>
      <p class="library-meta">${esc(description)}${length}${date}</p>
      ${prompt?'<p class="bank-prompt" lang="en">'+esc(prompt)+'</p>':''}</div>
    <div class="learn-actions">${summary?'<span class="bank-state"'+(known?' data-complete':'')+'>'+summary+'</span>':''}${exam}${study}</div>
    </article>`;
}

// 用该页自己的容器监听事件。离开后旧的搜索框被移除，不保留对上一轮题库的引用。
export function showBank(root,{library,saved,emptyState,button}){
  const values=key=>[...new Set(library.map(l=>l[key]).filter(Boolean))];
  const genres=['',...materialTypes.filter(kind=>library.some(l=>l.questions.some(q=>q.material?.kind===kind)))];
  const exams=library.some(l=>l.exam);
  const hasParts=library.some(l=>windowsOf(l).length>0);
  let size=18;
  const select=(key,field,title)=>{
    const choices=values(field);
    if(choices.length<2)return '';
    return '<select id="'+key+'-filter" class="filter" data-filter-key="'+key+'" aria-label="筛选'+title+'">'+
      choice('','全部'+title,state[key])+choices.map(v=>choice(v,v,state[key])).join('')+'</select>';
  };
  const times=[120,180,300].filter(max=>library.some(l=>l.exam?windowsOf(l).some(w=>playTime(w)<=max):l.audio.duration<=max));
  const time=hasParts&&times.length?'<select id="duration-filter" class="filter" data-filter-key="seconds" aria-label="筛选原声时长">'+
    choice(0,'全部时长',state.seconds)+times.map(max=>choice(max,max/60+' 分钟内',state.seconds)).join('')+'</select>':'';
  root.innerHTML=`<div class="listen-library">
    <div class="learn-toolbar listen-filter">
      <div class="bank-query">
      <label class="learn-search">${icon('search')}<input id="library-search" aria-label="搜索题组" type="search" maxlength="160"
        placeholder="${exams?'搜索考期、题名或英文题干':'搜索标题或英文题干'}" value="${esc(state.search)}"></label>
      ${button('search-examples','搜原句','wave','soft-button','aria-haspopup="dialog"')}</div>
      ${select('group','collection','题源')}${select('type','type','题型')}${time}</div>
    <div class="bank-choices">
      ${genres.length>1?'<div class="learn-tabs listen-genres" role="group" aria-label="按材料练习">'+genres.map(kind=>button('topic',kind||'全部','','chip','data-topic="'+kind+'"')).join('')+'</div>':''}
      <label class="unfinished"><input type="checkbox" data-unfinished${state.unfinished?' checked':''}>只看未完成</label>
    </div>
    <div id="bank-items"></div>
  </div>`;
  const host=root.firstElementChild;
  const items=host.querySelector('#bank-items');
  function paint(extend=false){
    if(!extend)size=18;
    host.querySelectorAll('[data-topic]').forEach(control=>{
      const active=control.dataset.topic===state.material;
      control.setAttribute('aria-pressed',String(active));control.classList.toggle('active',active);
    });
    const typed=state.search.trim()||state.group||state.material||state.type||+state.seconds||state.unfinished;
    const found=filteredListening(library,state,saved.lessons);
    if(!typed&&saved.lastLesson){
      const row=found.findIndex(x=>x.l.id===saved.lastLesson);
      if(row>0&&(found[row].stats.chosen||saved.lessons[saved.lastLesson]?.position>0)){
        found.unshift(...found.splice(row,1));
      }
    }
    const count=found.length;
    const part=state.material||+state.seconds;
    const label=part?' · 按篇练习，模考仍播放整卷':'';
    const reset=button('reset-filters','清除筛选','repeat','quiet');
    items.innerHTML=count?
      '<div class="bank-meta"><p class="bank-total" role="status">'+count+' 组'+label+'</p>'+(typed?reset:'')+'</div>'+
      '<div class="library-grid">'+found.slice(0,size).map(row=>lessonRow(row,saved,button)).join('')+'</div>'+
      (size<count?button('more-lessons','再显示 '+Math.min(18,count-size)+' 组','down','quiet'):''):
      emptyState('search','没有匹配的题组','换一个关键词，或清除筛选条件。',reset);
  }
  host.oninput=e=>{if(e.target.id==='library-search'){state.search=e.target.value;paint();}};
  host.onchange=e=>{
    const key=e.target.dataset.filterKey;
    if(e.target.matches('[data-unfinished]'))state.unfinished=e.target.checked;
    else if(['type','group','seconds'].includes(key)){
      state[key]=e.target.value;
      if(key==='type')state.material='';
    }else return;
    paint();
  };
  host.onclick=e=>{
    const b=e.target.closest('[data-act]');
    if(!b)return;
    switch(b.dataset.act){
      case 'topic':
        state.material=b.dataset.topic;state.type='';
        if(host.querySelector('#type-filter'))host.querySelector('#type-filter').value='';
        paint();break;
      case 'more-lessons':{
        const last=size;size+=18;paint(true);
        items.querySelectorAll('[data-act=open-lesson]')[last]?.focus({preventScroll:true});
        break;
      }
      case 'reset-filters':
        Object.assign(state,defaults());
        for(const filter of host.querySelectorAll('[data-filter-key]'))filter.selectedIndex=0;
        host.querySelector('[data-unfinished]').checked=false;
        host.querySelector('input[type=search]').value='';
        paint();host.querySelector('input[type=search]').focus({preventScroll:true});break;
    }
  };
  paint();
}
