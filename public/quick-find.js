import {icon} from './icons.js';
import {escapeHtml as esc} from './html.js';
import {examTerms,listPapers,paperMatches,setName} from './catalog.mjs';
import {practiceUrl} from './paper-attempt.js';

const shortcuts={
  papers:'真题 卷子 历年 试卷',exam:'模考 全真 考试',studio:'精听 原声 跟读 听写 练口语',
  bank:'新闻 讲座 对话 短文 听力',skills:'阅读 阅读理解 写作 作文 翻译 选词 匹配',
  progress:'成绩 学习 备份 导入 日历 进度',mistakes:'错题 打印 重练 订正 纠错',vocab:'单词 背词 生词 词表 拼写 Anki 导出 复习'
};
const symbols={exam:'question',papers:'file',skills:'text',progress:'bookmark'};
const spelling=/^[a-z][a-z'’\s-]{0,119}$/i;
const lower=value=>String(value||'').normalize('NFKC').toLowerCase();
export function findResults({query,actions,papers,topics,words}){
  const text=lower(query.trim()),terms=examTerms(text),compact=text.replace(/\s+/g,'');
  if(!text)return actions.filter(a=>a.show);
  const includes=(...values)=>text.split(/\s+/).every(token=>values.some(v=>lower(v).includes(token)));
  const direct=actions.filter(r=>includes(r.name,r.terms));
  const out=direct.slice(0,5);
  if(spelling.test(text))out.push({name:'在听力原文中搜「'+query.trim()+'」',icon:'wave',type:'raw',target:query.trim(),hint:'整库搜句'});
  const matches=[];
  for(const word of words){
    if(typeof word?.term!=='string')continue;
    const hit=lower(word.term),exact=hit===text;
    if(!exact&&(matches.length>=4||!includes(hit,word.meaning)))continue;
    const row={name:word.term,hint:word.meaning||'生词本',icon:'vocab',type:'word',target:word.term};
    if(exact){out.unshift(row);break;}
    matches.push(row);
  }
  out.push(...matches);
  const aliases={'选词填空':'cloze','长篇匹配':'match','仔细阅读':'read','写作':'writing','作文':'writing','翻译':'translation'};
  const byTopic=Object.keys(aliases).find(k=>compact.includes(k));
  if(terms.length&&!byTopic){
    for(const p of papers.filter(p=>!p.unavailable&&paperMatches(p,terms)).slice(0,6)){
      out.push({name:p.year+' 年 '+p.month+' 月 · '+(p.level===4?'四级':'六级')+' · '+setName(p.set),
        icon:'file',hint:'整卷',type:'link',target:practiceUrl(p.id)});
    }
  }
  const topicsTerms=byTopic?examTerms(text.replace(byTopic,'')):terms;
  for(const r of topics.filter(r=>(!byTopic||aliases[byTopic]===r.mode)&&
    topicsTerms.every(t=>paperMatches(r.p,[t])||lower(r.title).includes(t))).slice(0,5)){
    if(!byTopic&&!topicsTerms.length)break;
    const label={cloze:'选词填空',match:'长篇匹配',read:'仔细阅读',writing:'写作',translation:'翻译'}[r.mode];
    out.push({name:(r.title||label)+' · '+r.label,hint:label,icon:'text',type:'link',target:r.path});
  }
  return [...out,...direct.slice(5)].slice(0,18);
}

// 输入与匹配均留在本机。只有输入内容后才加载公共材料索引，用户的关键词不会进入 URL。
export function quickFind({host,routes,words,onSelect,full,room}){
  const actions=[
    {icon:'wave',name:'原声随身听',hint:'连听难句',terms:'收藏句 生词 错题 播放列表',type:'queue',show:true},
    {icon:'search',name:'搜原句',hint:'听力真题',terms:'例句 查词 单词 搜索',type:'raw',show:true},
    {icon:'studio',name:'本地精听',hint:'音频与字幕',terms:'SRT VTT 字幕 文件',type:'link',target:'#local',show:true},
    {icon:'file',name:'本地精读',hint:'PDF 或文章',terms:'粘贴 外刊 文件 TXT',type:'link',target:'#reader',show:true},
    {icon:'language',name:'图解词汇',hint:'高中与大学',terms:'高中 单词 背词 图解词汇 例句 导入词表 四级',type:'link',target:'#atlas/',show:true},
    {icon:'vocab',name:'原句拼写',hint:'生词本',terms:'单词 自测 复习 听写',type:'spell',show:words.length>0}
  ];
  if(full)actions.push({icon:'text',name:'我的题库',hint:'导入和练习',terms:'高中 大学 导入题库 试卷 校卷 作业 文件',type:'link',target:'#papers/mine',show:true});
  if(full)for(const [key,name] of Object.entries({writing:'写作',translation:'翻译',read:'仔细阅读',cloze:'选词填空',match:'长篇匹配'}))
    actions.push({icon:'text',name:name+'专项',terms:key==='writing'?'作文':'阅读',hint:'单独练习',type:'link',target:'#skills/'+key});
  for(const [id,name] of Object.entries(routes))
    actions.push({icon:symbols[id]||id,name,terms:shortcuts[id],hint:'前往',type:'link',target:'#'+id});
  if(room)actions.push({icon:'spark',name:'AI 研习室',terms:'提问 智能 助手 导师 讲题 笔记',type:'room',show:true});
  actions.push({icon:'sliders',name:'AI 设置',terms:'Key 模型 连接 密钥',type:'settings'});
  const input=host.querySelector('input'),list=host.querySelector('[role=listbox]'),notice=host.querySelector('[role=status]');
  let papers=[],topics=[],data,rows=[],current=0,warning=false,busy=false;
  function focus(index,scroll=false){
    if(!rows.length){input.removeAttribute('aria-activedescendant');return;}
    const old=list.children[current];
    if(old)old.setAttribute('aria-selected','false');
    current=(index+rows.length)%rows.length;
    const row=list.children[current];
    row.setAttribute('aria-selected','true');
    input.setAttribute('aria-activedescendant',row.id);
    if(scroll)row.scrollIntoView({block:'nearest'});
  }
  function render(preserve=false){
    if(!host.isConnected)return;
    const before=preserve&&rows[current];
    const query=input.value;
    rows=findResults({query,actions,papers,topics,words});
    const selected=before?rows.findIndex(r=>r.type===before.type&&r.name===before.name):-1;
    list.innerHTML=rows.map((r,i)=>`<li id="find-${i}" role="option" aria-selected="false" data-index="${i}">
      ${icon(r.icon,18)}<span>${esc(r.name)}</span><small>${esc(r.hint||'')}</small></li>`).join('');
    notice.textContent=!query.trim()?'输入单词、考期、主题或功能名称':busy?'正在读取目录…':warning?'部分试题索引未载入':rows.length?rows.length+' 个结果':'没有匹配结果，试试更短的关键词。';
    if(!preserve)list.scrollTop=0;
    focus(Math.max(0,selected));
  }
  function request(){
    if(!data&&full&&input.value.trim()){
      busy=true;
      data=Promise.allSettled([listPapers(),import('./skill-catalog.js').then(module=>module.skillRows())])
        .then(([a,b])=>{
          if(!host.isConnected)return;
          papers=a.value||[];topics=b.value?.rows||[];busy=false;
          warning=a.status==='rejected'||b.status==='rejected';
          render(true);
        });
    }
    render();
  }
  input.oninput=e=>{if(!e.isComposing)request();};
  input.oncompositionend=request;
  input.onkeydown=e=>{
    if(e.isComposing||e.ctrlKey||e.metaKey||e.altKey||!rows.length)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();focus(current+(e.key==='ArrowDown'?1:-1),true);}
    if(e.key==='Enter'){e.preventDefault();onSelect(rows[current]);}
  };
  list.onpointerdown=e=>{if(e.pointerType==='mouse')e.preventDefault();};
  list.onpointermove=e=>{const r=e.target.closest('[data-index]');if(e.pointerType==='mouse'&&r)focus(+r.dataset.index);};
  list.onclick=e=>{const r=e.target.closest('[data-index]');if(r)onSelect(rows[+r.dataset.index]);};
  render();input.focus({preventScroll:true});
}
