/* 两个站共用阅读器。只传词库中的公开编号，账号、题目、笔记和熟悉程度始终留在原站。 */
(() => {
  'use strict';
  const root = new URL('.', document.currentScript.src);
  const version = '2aac45ea5de6252554d28e40085a88bd5c24c462';
  const url = name => new URL(name + '?v=' + version.slice(0,12),root);
  const topics = {education:'教育',work:'职场',technology:'科技',science:'科学',environment:'环境',health:'健康',
    society:'社会',government:'政府',economy:'经济',media:'媒体',arts:'艺术',travel:'旅行',city:'城市',nature:'自然',
    daily:'生活',emotion:'情感',thinking:'思维',sport:'运动',history:'历史'};
  const esc = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
  const lower = word => word.trim().toLowerCase().replaceAll('’',"'");
  const svg = path => `<svg viewBox="0 0 24 24" width="20" height="20" stroke="currentColor" stroke-width="1.7" fill="none" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true"><path d="${path}"/></svg>`;
  const prev = svg('m14.5 6-6 6 6 6'), next = svg('m9.5 6 6 6-6 6');
  const button = (name,title,icon) => `<button type="button" data-wa="${name}" aria-label="${title}" title="${title}">${icon}</button>`;
  const option = (value,text) => `<option value="${value}">${text}</option>`;
  let catalog, active;
  function load() {
    if(!catalog) catalog=fetch(url('catalog.json')).then(async response=>{
      if(!response.ok) throw Error();
      const data=await response.json();
      if(data.version!==version || data.rows.length!==7298 || data.illustrations!==7298) throw Error();
      return data.rows.map(([id,w,gloss,level,topic,core,start,size],i)=>
        ({id,w,gloss,level,topic,core,start,size,part:Math.floor(i/100),key:lower(w)}));
    }).catch(error=>{catalog=null;throw error;});
    return catalog;
  }
  // Range 失效时允许小型静态服务器返回整个分片，仍须校验字节边界与词头。
  async function detail(row,signal) {
    const {start,size,part}=row;
    const response=await fetch(url(part+'.atlas'),{headers:{Range:`bytes=${start}-${start+size-1}`},signal});
    if(![200,206].includes(response.status)) throw Error();
    let bytes=new Uint8Array(await response.arrayBuffer());
    if(response.status===200) bytes=bytes.subarray(start,start+size);
    const at=bytes.indexOf(0);
    if(bytes.length!==size || at<1 || at+12>=size) throw Error();
    const card=JSON.parse(new TextDecoder().decode(bytes.subarray(0,at)));
    if(card.id!==row.id || card.w!==row.w) throw Error();
    // 词页只允许同源与 data 图片。按单张转码，避免放宽 CSP 或长期持有 Blob URL。
    const image=await new Promise((resolve,reject)=>{
      const reader=new FileReader();
      reader.onload=()=>resolve(reader.result);
      reader.onerror=reject;
      reader.readAsDataURL(new Blob([bytes.subarray(at+1)],{type:'image/webp'}));
    });
    return {card,image};
  }
  const supported = row => !['prototype','__proto__','constructor'].includes(row.key);
  function page({card:x,image},tab,hidden) {
    const def=x.senses.map(s=>`<p><span>${esc(s.pos)}</span> ${esc(s.zh)}</p>`).join('');
    const sentence=(ex,label)=>`<section><h4>${label}</h4><p lang="en">${esc(ex.en)}</p><p>${esc(ex.zh)}</p></section>`;
    const section=(title,arr)=>arr.length?`<section><h4>${title}</h4><p>${arr.map(esc).join('　')}</p></section>`:'';
    const why=x.senses.map(s=>`<p lang="en">${esc(s.en)}</p>`).join('');
    const variants=[sentence(x.ex[1],'进阶例句')+sentence(x.ex[0],'日常例句'),
      section('常用搭配',x.col)+section('同根词',x.fam)+section('近义词',x.syn)+section('反义词',x.ant),
      `<section><h4>英文释义</h4>${why}</section>`+section('用法提示',[x.tip,x.note].filter(Boolean))];
    return `<div class="wa-hero"><div>
      <p class="wa-meta">${topics[x.topic]}　·　${esc(x.cefr)}</p>
      <h2 lang="en" class="${x.w.length>11?'wa-long':''}">${esc(x.w)}</h2>
      <div class="wa-ipa">英 ${esc(x.uk)}<br>美 ${esc(x.us)}</div>
      <div class="wa-meaning">${hidden?'':def}</div>
      </div><img src="${image}" alt="${esc(x.w)} 的词义插画" width="512" height="512"></div>
      ${hidden?`<div class="wa-recall"><p lang="en">${esc(x.ex[1].en)}</p><button class="wa-solid" data-wa="reveal">查看释义</button></div>`:
      `<div class="wa-tabs" role="group" aria-label="词条内容">${['例句','搭配','辨析'].map((label,i)=>`<button data-wa="tab" data-tab="${i}" aria-pressed="${i===tab}">${label}</button>`).join('')}</div>
      <div class="wa-sections">${variants[tab]}</div>`}
      <a class="wa-mobile-other" target="_blank" rel="noreferrer" hidden></a>
      <div class="wa-credit">图文由 AI 生成，分级仅供参考　<a href="${root}NOTICE.txt" target="_blank" rel="noopener">来源说明</a><br>
      <a href="https://github.com/designfuchen/word-atlas" target="_blank" rel="noreferrer">Word Atlas contributors</a> ·
      <a href="https://creativecommons.org/licenses/by/4.0/" target="_blank" rel="noreferrer">CC BY 4.0</a> · 已重新编排</div>`;
  }
  function open(opts) {
    if(active?.open || !opts.valid()) return;
    const host=document.createElement('dialog');
    active=host;
    host.className='wa-reader';
    host.setAttribute('aria-label','图解词汇');
    host.innerHTML=`<div class="wa-layout">
      <header><div>${button('list','选词',svg('M4 6h16M4 12h16M4 18h16'))}<strong>图解词汇</strong><small></small></div>
      <div><button data-wa="import">导入词表</button><button data-wa="recall" aria-pressed="false">先想后看</button>
      ${button('focus','专注阅读',svg('M4 9V5q0-1 1-1h4m6 0h4q1 0 1 1v4m0 6v4q0 1-1 1h-4m-6 0H5q-1 0-1-1v-4'))}
      ${button('close','关闭图册',svg('M6 6l12 12M6 18 18 6'))}</div></header>
      <aside><label>${svg('M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0zM15.5 15.5 21 21')}
      <input type="search" placeholder="查单词或释义" aria-label="查单词或释义" autocomplete="off" spellcheck="false"></label>
      <div class="wa-filters"><select aria-label="选择难度" data-level>
        ${option('','全部词汇')+option('school','高中词汇')+option('core','四级核心')+option('mine','我的词汇')+['A1','A2','B1','B2','C1','C2'].map(v=>option(v,v)).join('')}</select>
      <select aria-label="选择话题" data-topic>${option('','全部话题')+Object.entries(topics).map(([k,v])=>option(k,v)).join('')}</select></div>
      <div class="wa-results"></div>
      <div class="wa-batch"><button data-wa="batch">选取本组</button><button data-wa="selected"></button></div></aside>
      <div class="wa-reading"><div class="wa-page" tabindex="0"><p role="status">正在打开词库…</p></div>
        <div class="wa-message" role="status" hidden></div>
        <footer><div>${button('prev','上一个词',prev)}<small></small>${button('next','下一个词',next)}</div>
        <div><a class="wa-other" target="_blank" rel="noreferrer"></a><button data-wa="pick"></button>
        <button class="wa-solid" data-wa="save"></button></div></footer>
      </div></div>`;
    const $=selector=>host.querySelector(selector), action=name=>$('[data-wa="'+name+'"]');
    const input=$('input'), out=$('.wa-page'), results=$('.wa-results'), message=$('.wa-message');
    if(opts.single){
      action('import').hidden=true;
      $('.wa-batch').hidden=true;
      action('pick').hidden=true;
    }
    const selected=new Map();
    let rows=[],matches=[],pos=0,tab=0,recall=false,revealed=false,only=false,pending=false,controller,loaded,current;
    function tell(line='') {message.textContent=line;message.hidden=!line;}
    const valid=()=>host.open && host===active && opts.valid();
    // 只记住正常翻阅的位置。不持久化搜索内容、原文查询或别人分享的词组。
    const remember=()=>{
      if(!current||opts.term||opts.ids||only||input.value||!valid())return;
      try {
        opts.remember(JSON.stringify({id:current.id,topic:$('[data-topic]').value,level:$('[data-level]').value,recall}));
      } catch { /* 隐私浏览器禁止写入时仍可翻阅。 */ }
    };
    function close(){if(host.open)host.close();}
    host.onclose=()=>{controller?.abort();host.remove();if(active===host)active=null;};
    document.body.append(host);
    host.showModal();
    // 阅读时把焦点放在对话框本身，避免打开时默认选中关闭或导入操作。
    host.focus({preventScroll:true});
    function drawPage(reset=true) {
      if(!loaded)return;
      out.innerHTML=page(loaded,tab,recall&&!revealed);
      mobileLink();
      if(reset)out.scrollTop=0;
    }
    function mobileLink(){
      const link=$('.wa-mobile-other');
      if(!link)return;
      const original=$('.wa-other');
      link.hidden=original.hidden;link.href=original.href;
      link.textContent=opts.other+(selected.size?' · '+selected.size+' 词':'')+' ↗';
    }
    function controls() {
      const pick=action('pick'),save=action('save'),other=$('.wa-other');
      const batch=selected.size?[...selected.values()]:current?[current]:[];
      const already=current&&opts.has(current);
      const waiting=Boolean(current&&!loaded);
      $('header small').textContent=rows.length?rows.length.toLocaleString('en')+' 词':'';
      $('footer small').textContent=current?`${pos+1} / ${matches.length}`:'';
      action('prev').disabled=!current||pos===0;
      action('next').disabled=!current||pos+1===matches.length;
      action('batch').disabled=only||!current;
      action('selected').textContent=only?'返回全部':`已选 ${selected.size}`;
      action('selected').disabled=!only&&!selected.size;
      action('selected').setAttribute('aria-pressed',String(only));
      pick.textContent=current&&selected.has(current.id)?'取消选择':'选中';
      pick.disabled=!current||!supported(current)||pending||waiting;
      save.textContent=pending?'正在保存…':selected.size?`${opts.saveLabel} · ${selected.size}`:already?'已收录':opts.saveLabel;
      save.disabled=pending||!batch.length||(!selected.size&&(already||waiting))||!batch.every(supported)||
        (opts.single&&!!opts.term&&current?.key!==lower(opts.term));
      other.hidden=!batch.length||(!selected.size&&waiting);
      const peer=new URL(opts.peer);
      const {look,appearance}=document.documentElement.dataset;
      peer.searchParams.set('from','atlas');
      peer.searchParams.set('look',look==='warm'?'warm':'workspace');
      peer.searchParams.set('appearance',['dark','system'].includes(appearance)?appearance:'light');
      peer.hash='atlas/'+batch.map(row=>row.id).join(',');
      other.href=peer.href;
      other.textContent=opts.other;
      other.title='带上所选词头和界面外观，确认后才会保存';
      mobileLink();
      if(current&&!supported(current))tell('这是旧词库的保留字段，仍可查阅图文，暂不支持收藏。');
    }
    function list() {
      // 每次只渲染当前的 20 词。键盘翻页与窄屏选词共用同一位置。
      const first=Math.floor(pos/20)*20;
      const group=matches.slice(first,first+20);
      results.innerHTML=group.map((row,i)=>`<button data-wa="word" data-i="${first+i}" aria-current="${row===current}">
        <span lang="en">${esc(row.w)}</span><small>${selected.has(row.id)?'✓':opts.has(row)?'已收录':esc(row.level)}</small></button>`).join('')+
        (matches.length>20?`<div class="wa-groups"><button data-wa="back" ${first===0?'disabled':''}>上一组</button><button data-wa="more" ${first+20>=matches.length?'disabled':''}>下一组</button></div>`:'');
      const item=results.querySelector('[aria-current=true]');
      if(item && (item.offsetTop<results.scrollTop || item.offsetTop+item.offsetHeight>results.scrollTop+results.clientHeight))
        results.scrollTop=item.offsetTop;
    }
    async function select(n) {
      controller?.abort();controller=new AbortController();
      const {signal}=controller;
      loaded=null;pos=n;current=matches[n];revealed=false;
      out.removeAttribute('aria-busy');out.inert=false;
      tell();controls();list();out.scrollTop=0;
      if(!current) {
        out.innerHTML='<div class="wa-no"><h3>没有匹配的词条</h3><button data-wa="reset">返回全部词条</button></div>';
        return;
      }
      // 快速切词时不闪过一整屏加载文案。旧图文立即失去交互，避免选错词。
      out.setAttribute('aria-busy','true');out.inert=true;
      const delay=setTimeout(()=>{
        if(!signal.aborted)out.innerHTML='<div class="wa-no" role="status">正在打开图词…</div>';
      },180);
      try {
        const entry=await detail(current,signal);
        if(signal.aborted||!valid())return;
        loaded=entry;controls();drawPage();remember();
      } catch {
        if(!signal.aborted&&valid())out.innerHTML='<div class="wa-no">这张图词未能加载。<button data-wa="retry">重试</button></div>';
      } finally {
        clearTimeout(delay);
        if(!signal.aborted){out.removeAttribute('aria-busy');out.inert=false;}
      }
    }
    function filter(resumeId) {
      const q=lower(input.value),level=$('[data-level]').value,topic=$('[data-topic]').value;
      const source=only?[...selected.values()]:rows;
      matches=source.filter(r=>(!q||r.key.includes(q)||r.gloss.toLowerCase().includes(q))&&
        (!level||(level==='core'?r.core===1:level==='school'?r.core===2:level==='mine'?opts.has(r):r.level===level))&&(!topic||r.topic===topic));
      if(q)matches.sort((a,b)=>Number(b.key===q)-Number(a.key===q)||Number(b.key.startsWith(q))-Number(a.key.startsWith(q)));
      results.scrollTop=0;select(resumeId?Math.max(0,matches.findIndex(row=>row.id===resumeId)):0);
    }
    function reset() {
      input.value='';$('[data-level]').value='';$('[data-topic]').value='';
    }
    async function start(){
      try {
        rows=await load();
        if(!valid())return;
        if(opts.ids) {
          const ids=opts.ids.split(',');
          const map=new Map(rows.map(row=>[row.id,row]));
          if(ids.length>20||ids.some(id=>!map.has(id))) {
            filter();tell('链接里的词条无效，已打开全部词库。');return;
          }
          for(const id of ids)if(supported(map.get(id)))selected.set(id,map.get(id));
          only=!!selected.size;
          if(!only)input.value=map.get(ids[0]).w;
        } else input.value=opts.term||'';
        let previous;
        if(!opts.term&&!opts.ids){
          try{previous=JSON.parse(opts.resume());}catch{}
          if(previous&&typeof previous.id==='string'){
            $('[data-level]').value=previous.level;
            $('[data-topic]').value=previous.topic;
            recall=previous.recall===true;
            action('recall').setAttribute('aria-pressed',String(recall));
          }
        }
        filter(previous?.id);
        if(only)tell(`收到 ${selected.size} 个词，确认后才会保存。`);
      }catch{
        out.innerHTML='<div class="wa-no">暂时无法打开图册，请检查网络或登录状态。<button data-wa="load">重新加载</button></div>';
      }
    }
    let debounce;
    input.addEventListener('input',()=>{clearTimeout(debounce);debounce=setTimeout(()=>{if(valid())filter();},160);});
    host.addEventListener('change',e=>{if(e.target.matches('select'))filter();});
    host.addEventListener('keydown',e=>{
      e.stopPropagation();
      if(e.altKey||e.ctrlKey||e.metaKey||e.isComposing||e.target.matches('input,select'))return;
      if(e.key==='ArrowRight'||e.key==='ArrowLeft'){
        e.preventDefault();action(e.key==='ArrowRight'?'next':'prev').click();
      }
    });
    host.addEventListener('click',async e=>{
      const el=e.target.closest('button[data-wa]');
      if(!el||el.disabled||!valid())return;
      switch(el.dataset.wa) {
        case 'close':close();break;
        case 'import':if(!pending&&!opts.single){close();opts.importList();}break;
        case 'load':start();break;
        case 'retry':select(pos);break;
        case 'list':host.classList.toggle('wa-listing');list();break;
        case 'focus':el.setAttribute('aria-pressed',String(host.classList.toggle('wa-focused')));break;
        case 'recall':
          recall=!recall;revealed=false;el.setAttribute('aria-pressed',String(recall));drawPage();remember();break;
        case 'reveal':revealed=true;drawPage();break;
        case 'tab':tab=Number(el.dataset.tab);drawPage(false);action('tab').parentNode.children[tab].focus({preventScroll:true});break;
        case 'word':host.classList.remove('wa-listing');select(Number(el.dataset.i));break;
        case 'back':case 'more':select((Math.floor(pos/20)+(el.dataset.wa==='more'?1:-1))*20);break;
        case 'next':case 'prev':select(pos+(el.dataset.wa==='next'?1:-1));break;
        case 'reset':only=false;reset();filter();break;
        case 'selected':only=!only;reset();filter();break;
        case 'pick':case 'batch':{
          if(pending||!current)return;
          const batch=el.dataset.wa==='batch';
          const group=batch?matches.slice(pos-pos%20,pos-pos%20+20):[current];
          if(!batch&&selected.has(current.id))selected.delete(current.id);
          else {
            const candidates=group.filter(supported);
            if(new Set([...selected.keys(),...candidates.map(r=>r.id)]).size>20){tell('一轮最多选 20 个词。可以先保存这组，再选下一组。');break;}
            for(const row of candidates)selected.set(row.id,row);
          }
          if(only){only=!!selected.size;filter();}
          else {tell();list();controls();}
          if(batch)host.classList.remove('wa-listing');
          break;
        }
        case 'save':{
          if(pending)return;
          const batch=selected.size?[...selected.values()]:[current];
          pending=true;controls();tell();
          try {
            const result=await opts.save(batch,valid);
            if(!valid())return;
            selected.clear();only=false;close();opts.done(result);
          }catch(error){
            if(valid())tell(error.message||'暂时无法保存，请稍后再试。');
          }finally{pending=false;if(valid())controls();}
          break;
        }
      }
    });
    controls();start();
  }
  async function glossary(){
    return new Map((await load()).map(row=>[row.key,row.gloss.slice(0,240)]));
  }
  window.TingAtlas=Object.freeze({open,glossary,close:()=>active?.close()});
})();
