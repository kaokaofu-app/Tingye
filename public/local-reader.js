import {icon} from './icons.js';

const textBytes=1024*1024,pdfBytes=16*textBytes,maxPages=300,chunkSize=2000;
const tokens=/[A-Za-z]+(?:[’‘'‑‐-][A-Za-z]+)*/g;
const failure=message=>Object.assign(Error(message),{readerMessage:message});
const timeoutMessage='读取超时，请保存较小的 PDF，或复制文字后重试。';
const stopIfClosed=signal=>{if(signal.aborted)throw new DOMException('已停止','AbortError');};
function loadStyle(){
  if(document.querySelector('link[data-local-reader-style]'))return;
  const link=document.createElement('link');
  link.rel='stylesheet';
  link.dataset.localReaderStyle='';
  link.href=typeof __TY_ASSETS__==='undefined'?'/local-reader.css':__TY_ASSETS__['local-reader.css'];
  link.onerror=()=>link.remove();
  document.head.append(link);
}
async function deadline(promise){
  let timer;
  try{
    return await Promise.race([promise,new Promise((_,reject)=>{
      timer=setTimeout(()=>reject(failure(timeoutMessage)),18000);
    })]);
  }finally{clearTimeout(timer);}
}

// 只在有空白的位置换页，长英文单词不会在页边被切成两个可以误收藏的词。
function segments(paragraph){
  const result=[];
  let rest=paragraph.trim();
  while(rest.length>chunkSize){
    const sample=rest.slice(0,chunkSize);
    const end=Math.max(sample.lastIndexOf('. '),sample.lastIndexOf('? '),sample.lastIndexOf('! '));
    const split=end>chunkSize*.6?end+1:sample.lastIndexOf(' ');
    if(split<1)throw failure('连续文字过长，请先按句分行或添加空格。');
    result.push(rest.slice(0,split));
    rest=rest.slice(split).trimStart();
  }
  if(rest)result.push(rest);
  return result;
}
export function paginateArticle(text){
  if(typeof text!=='string'||!text.trim())throw failure('请先粘贴英文文章，或选择本机文件。');
  if(text.length>textBytes||new TextEncoder().encode(text).length>textBytes)throw failure('文字超过 1 MB，请分段阅读。');
  if(/[\0-\x08\x0b\x0e-\x1f]/.test(text))throw failure('文件中含有不可读字符，请另存为 UTF-8 纯文本。');
  const pages=[],lines=text.replace(/\r\n?|\f/g,'\n').split('\n',30001);
  if(lines.length>30000)throw failure('文章行数过多，请分段阅读。');
  let size=0,rows=[];
  for(const line of lines){
    for(const paragraph of segments(line.replace(/[ \t]+/g,' '))){
      if(size+paragraph.length>chunkSize||rows.length>=32){
        pages.push(rows);rows=[];size=0;
      }
      if(pages.length>=maxPages)throw failure('文章超过 300 页，请拆分后再阅读。');
      rows.push(paragraph);
      size+=paragraph.length;
    }
  }
  if(rows.length)pages.push(rows);
  if(!pages.length)throw failure('请先粘贴英文文章，或选择本机文件。');
  return pages;
}

function textSource(text,title){
  const pages=paginateArticle(text);
  return {title,total:pages.length,read:async index=>({rows:pages[index]})};
}

// 只处理 PDF.js 的文本流，忽略图片、脚本、表单、链接和附件。
// 同一行内按字形位置补空格，段落以明显的大行距、缩进或另起一栏为界。
export function pdfParagraphs(items){
  const lines=[];
  let row=null;
  for(const item of items){
    if(typeof item.str!=='string')continue;
    const [,,,,x,y]=item.transform||[];
    const size=Math.max(1,Math.abs(item.height)||10);
    if(!row||Math.abs(y-row.y)>size*.65){
      row={x,y,size,text:'',edge:x};
      lines.push(row);
    }
    if(row.text&&x-row.edge>size*.18&&!/\s$/.test(row.text)&&!/^[\s,.;:?!]/.test(item.str))row.text+=' ';
    row.text+=item.str;
    row.edge=x+item.width;
    if(item.hasEOL)row=null;
  }
  const paragraphs=[];
  let previous;
  for(const line of lines){
    const clean=line.text.replace(/\s+/g,' ').trim();
    if(!clean)continue;
    const newPart=!previous||previous.y-line.y>Math.max(line.size,previous.size)*1.62||
      previous.y<line.y||Math.abs(previous.x-line.x)>line.size*1.35||
      previous.size>line.size*1.18||line.size>previous.size*1.18;
    if(newPart)paragraphs.push(clean);
    else paragraphs[paragraphs.length-1]+=(paragraphs.at(-1).endsWith('-')?'':' ')+clean;
    previous=line;
  }
  return paragraphs.flatMap(segments);
}
async function pageText(doc,index,signal){
  const page=await doc.getPage(index+1);
  let reader,complete=false;
  try{
    stopIfClosed(signal);
    reader=page.streamTextContent().getReader();
    const items=[];
    let chars=0;
    while(true){
      stopIfClosed(signal);
      const {done,value}=await reader.read();
      if(done){complete=true;break;}
      for(const item of value.items){
        if(typeof item.str!=='string')continue;
        chars+=item.str.length;
        if(chars>24000||items.length>=18000)throw failure('这页内容过大，请复制需要的段落后再读。');
        items.push(item);
      }
    }
    const rows=pdfParagraphs(items);
    if(rows.length>500)throw failure('这页排版过于复杂，请复制需要的段落后再读。');
    return rows.length?{rows}:{rows:[],note:'这一页没有可提取的文字。扫描件需先识别为文字，或换一页试试。'};
  }finally{
    if(reader&&!complete)void reader.cancel().catch(()=>{});
    page.cleanup();
  }
}
async function openPdf(bytes,title,signal){
  if(!new TextDecoder().decode(bytes.subarray(0,1024)).includes('%PDF-'))throw failure('文件内容与 PDF 格式不符，请重新选择。');
  const pdf=await import('./vendor/pdfjs/pdf.min.mjs');
  stopIfClosed(signal);
  pdf.GlobalWorkerOptions.workerSrc=typeof __TY_ASSETS__==='undefined'?'/vendor/pdfjs/pdf.worker.min.mjs':__TY_ASSETS__['vendor/pdfjs/pdf.worker.min.mjs'];
  const task=pdf.getDocument({
    data:bytes,isEvalSupported:false,useSystemFonts:false,disableFontFace:true,enableXfa:false,
    useWorkerFetch:false,useWasm:false,disableRange:true,disableStream:true,disableAutoFetch:true,
    verbosity:pdf.VerbosityLevel.ERRORS
  });
  const cache=new Map();
  signal.addEventListener('abort',()=>{
    cache.clear();
    void task.destroy().catch(()=>{});
  },{once:true});
  const doc=await task.promise;
  stopIfClosed(signal);
  if(!doc.numPages||doc.numPages>maxPages)throw failure('请选择 1 至 300 页的 PDF，较长的文件请先拆分。');
  const permissions=await doc.getPermissions();
  if(permissions&&!permissions.includes(pdf.PermissionFlag.COPY))throw failure('这份 PDF 限制复制文字，请选择允许提取文本的版本。');
  return {title,pdf:true,total:doc.numPages,async read(index){
    stopIfClosed(signal);
    if(cache.has(index))return cache.get(index);
    let result;
    try{result=await deadline(pageText(doc,index,signal));}
    catch(error){
      stopIfClosed(signal);
      if(error.readerMessage===timeoutMessage)throw error;
      result={rows:[],note:error.readerMessage||'这页文字无法提取，可尝试换页或直接粘贴文字。'};
    }
    stopIfClosed(signal);
    // 跨页检索也只缓存最近几页，不把整份 PDF 文本常驻浏览器。
    if(cache.size>=6)cache.delete(cache.keys().next().value);
    cache.set(index,result);
    return result;
  }};
}
async function fileSource(file,signal){
  const ext=file.name.split('.').at(-1).toLowerCase();
  if(!['pdf','txt','md'].includes(ext))throw failure('请选择 PDF、TXT 或 Markdown 文件。');
  if(!file.size)throw failure('这个文件是空的，请换一份材料。');
  if(file.size>(ext==='pdf'?pdfBytes:textBytes))throw failure('文件过大。PDF 上限 16 MB，文本上限 1 MB。');
  const bytes=new Uint8Array(await file.arrayBuffer());
  stopIfClosed(signal);
  if(ext==='pdf')return openPdf(bytes,file.name,signal);
  let text;
  try{text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
  catch{throw failure('无法读取文本，请将文件另存为 UTF-8 编码后重试。');}
  return textSource(text,file.name);
}

const action=(id,label,glyph='',attr='')=>`<button type="button" data-lr="${id}" ${attr}>${glyph?icon(glyph,17):''}${label}</button>`;
const square=(id,label,glyph)=>action(id,'',glyph,`class="lr-square" title="${label}" aria-label="${label}"`);
const template=()=>`<header class="lr-head">
  ${action('back','返回','left')}<h1>本地精读</h1>${action('clear','结束阅读','','hidden')}
</header>
<section class="lr-input">
  <div class="lr-intro"><h2>读一篇自己的文章</h2><p>点词查义，逐段精读。文章只在本页处理，离开后不保留。</p></div>
  <div class="lr-pad">
    <textarea lang="en" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="none" aria-label="粘贴英文文章" placeholder="粘贴英文文章，或把文件拖到这里…" rows="9"></textarea>
    <div class="lr-pick">
      <input type="file" aria-label="选择阅读文件" accept=".pdf,.txt,.md" hidden>
      ${action('file','选择文件','file')}${action('paste','开始精读','','class="lr-main"')}
      ${action('cancelLoad','取消读取','','hidden')}
    </div>
  </div>
  <p class="lr-fine">可复制文字的 PDF，最多 16 MB、300 页。UTF-8 的 TXT 和 Markdown 按纯文本读取，最多 1 MB。</p>
</section>
<p class="lr-alert" role="alert"></p>
<div class="lr-session" hidden>
  <div class="lr-title"><strong data-title></strong><span data-count></span></div>
  <div class="lr-tools">
    <div class="lr-paging" role="group" aria-label="阅读翻页">
      ${square('prev','上一页','left')}<select aria-label="阅读页码"></select>${square('next','下一页','right')}
    </div>
    ${action('find','查找','search','aria-expanded="false"')}
    ${action('focus','逐段','text','aria-pressed="false"')}
    ${square('settings','阅读设置','sliders')}
  </div>
  <div class="lr-search" hidden>
    <input type="search" maxlength="96" autocomplete="off" spellcheck="false" autocorrect="off" aria-label="全文查找" placeholder="查找词语或短句">
    ${square('before','上一个匹配','left')}${square('after','下一个匹配','right')}
    ${action('stop','停止','','hidden')}
  </div>
  <div class="lr-settings" hidden>
    <label>字号<select data-size><option value="16">小</option><option value="19" selected>标准</option><option value="22">大</option><option value="26">特大</option></select></label>
    <label>行距<select data-height><option value="1.55">紧凑</option><option value="1.85" selected>标准</option><option value="2.2">宽松</option></select></label>
  </div>
  <div class="lr-paragraphs" hidden>${action('prevPart','上一段','left')}<span></span>${action('nextPart','下一段','right')}</div>
  <p class="lr-result" role="status" aria-live="polite"></p>
  <article class="lr-article" lang="en" tabindex="-1" aria-label="本地阅读正文"></article>
  <div class="lr-bottom">${action('goPrev','上一页','left')}${action('goNext','下一页','right')}</div>
</div>
<p class="lr-loading" role="status"></p>`;

export function articleHits(rows,needle){
  if(!needle)return [];
  // 用户输入是普通文字，括号、问号等按字面量检索。
  const regex=new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu');
  const hits=[];
  rows.forEach((row,i)=>{
    for(const m of row.matchAll(regex))hits.push({row:i,start:m.index,end:m.index+m[0].length});
  });
  return hits;
}

function renderRows(article,state){
  const {rows}=state.page,fragment=document.createDocumentFragment();
  const matches=state.hits;
  let cursor=0,wordCount=0,selected;
  // 来自本机文件的每一个字符都通过文本节点进入页面。全文检索横跨单词时，
  // 每段匹配仍留在自己的词节点中，查词只取点击的那个英文词。
  rows.forEach((text,index)=>{
    if(state.focus&&index!==state.part)return;
    const p=document.createElement('p');
    p.dataset.row=String(index);
    function append(node,start,end){
      while(cursor<matches.length&&(matches[cursor].row<index||
        (matches[cursor].row===index&&matches[cursor].end<=start)))cursor++;
      for(let k=cursor;k<matches.length;k++){
        const hit=matches[k];
        if(hit.row!==index||hit.start>=end)break;
        if(hit.start>start)node.append(text.slice(start,hit.start));
        const marker=document.createElement('mark');
        if(k===state.hit){marker.className='lr-match';selected??=marker;}
        marker.textContent=text.slice(Math.max(start,hit.start),Math.min(end,hit.end));
        node.append(marker);
        start=Math.min(hit.end,end);
      }
      if(start<end)node.append(text.slice(start,end));
    }
    let offset=0;
    for(const match of text.matchAll(tokens)){
      const end=match.index+match[0].length;
      if(match[0].length>120)continue;
      if(offset<match.index)append(p,offset,match.index);
      const word=document.createElement('span');
      word.className='lr-word';
      word.setAttribute('role','button');
      word.tabIndex=wordCount++===0?0:-1;
      append(word,match.index,end);
      p.append(word);
      offset=end;
    }
    if(offset<text.length)append(p,offset,text.length);
    fragment.append(p);
  });
  article.replaceChildren(fragment);
  return selected;
}

export function mountLocalReader({root,signal,back,lookup,toast}){
  if(signal.aborted)return;
  loadStyle();
  const pane=document.createElement('section');
  pane.className='local-reader';
  pane.translate=false;
  pane.innerHTML=template();
  root.replaceChildren(pane);
  const $=s=>pane.querySelector(s),btn=id=>$('[data-lr="'+id+'"]');
  const input=$('.lr-input'),paste=$('textarea'),picker=$('[type=file]'),session=$('.lr-session');
  const article=$('.lr-article'),select=$('.lr-paging select'),search=$('.lr-search'),field=search.querySelector('input');
  const settings=$('.lr-settings'),parts=$('.lr-paragraphs'),notice=$('.lr-alert'),status=$('.lr-result'),message=$('.lr-loading');
  const listeners=new AbortController();
  let group=null,state=null;
  const active=s=>!!s&&s===state&&!signal.aborted&&!group.signal.aborted;
  function busy(value){
    btn('file').disabled=btn('paste').disabled=value;
    paste.disabled=value;
    btn('cancelLoad').hidden=!value;
    message.textContent=value?'正在本机读取…':'';
  }
  function reset(){
    group?.abort();
    group=state=null;
    busy(false);
    pane.removeAttribute('data-dragging');
    notice.textContent=status.textContent=field.value=$('[data-title]').textContent='';
    picker.value='';
    article.replaceChildren();
    select.replaceChildren();
    session.hidden=search.hidden=settings.hidden=btn('clear').hidden=true;
    input.hidden=false;
    btn('settings').setAttribute('aria-expanded','false');
    btn('find').setAttribute('aria-expanded','false');
  }
  function close(){
    signal.removeEventListener('abort',close);
    listeners.abort();
    reset();
    paste.value='';
    pane.remove();
  }
  signal.addEventListener('abort',close,{once:true});
  // 页面进了浏览器的前进后退缓存，也不保留上一份私人材料。
  window.addEventListener('pagehide',()=>{reset();paste.value='';},{signal:listeners.signal});
  btn('back').onclick=()=>back();
  btn('clear').onclick=()=>{reset();paste.focus();};
  btn('cancelLoad').onclick=()=>{reset();btn('file').focus();};
  function tools(){
    const {doc,index,page,part,focus,working}=state;
    const first=index===0,last=index===doc.total-1;
    select.value=String(index);
    select.disabled=working||doc.total===1;
    btn('prev').disabled=btn('goPrev').disabled=working||first;
    btn('next').disabled=btn('goNext').disabled=working||last;
    $('.lr-bottom').hidden=doc.total===1||focus;
    btn('focus').disabled=working||!page.rows.length;
    btn('focus').setAttribute('aria-pressed',String(focus));
    parts.hidden=!focus||!page.rows.length;
    parts.querySelector('span').textContent=(part+1)+' / '+page.rows.length;
    btn('prevPart').disabled=working||first&&part===0;
    btn('nextPart').disabled=working||last&&part===page.rows.length-1;
    field.readOnly=working;
    btn('before').disabled=btn('after').disabled=working;
    btn('find').disabled=working;
    btn('stop').hidden=!working||!state.searching;
    session.setAttribute('aria-busy',String(working));
  }
  function render(jump=false){
    const {page,hit,hits,index,doc,part,focus}=state;
    tools();
    const body=focus?[page.rows[part]||'']:page.rows;
    const count=body.reduce((n,t)=>n+(t.match(tokens)?.length||0),0);
    $('[data-count]').textContent=(focus?'本段 ':'本页 ')+count+' 词';
    status.textContent=page.note||(hit>=0?'第 '+(index+1)+' 页 · 本页第 '+(hit+1)+' / '+hits.length+' 处':
      doc.pdf?'从 PDF 提取的文字，分栏顺序可能有差异。点词可查义。':'点词查义 · 用左右方向键移动到相邻单词');
    const selected=renderRows(article,state);
    if(selected)selected.scrollIntoView({block:'center'});
    else if(jump)$('.lr-tools').scrollIntoView({block:'start'});
  }
  function problem(error){
    const reason=error?.readerMessage||(error?.name==='PasswordException'?'这份 PDF 需要密码，请使用未加密的副本。':
      '文件无法读取，请检查文件是否完整，或直接粘贴文章。');
    reset();
    notice.textContent=reason;
  }
  async function start(file){
    if(group||signal.aborted)return;
    const next=new AbortController();
    group=next;
    busy(true);
    notice.textContent='';
    try{
      const doc=file?await deadline(fileSource(file,next.signal)):textSource(paste.value,'粘贴的文章');
      stopIfClosed(next.signal);
      const page=await doc.read(0);
      stopIfClosed(next.signal);
      if(doc.total===1&&page.note)throw failure(page.note);
      state={doc,page,index:0,part:0,focus:false,working:false,searching:false,hits:[],hit:-1,query:''};
      $('[data-title]').textContent=doc.title;
      select.replaceChildren(...Array.from({length:doc.total},(_,i)=>new Option((i+1)+' / '+doc.total,String(i))));
      paste.value='';
      busy(false);
      input.hidden=true;
      session.hidden=btn('clear').hidden=false;
      render();
      article.focus({preventScroll:true});
    }catch(error){if(group===next)problem(error);}
  }
  btn('file').onclick=()=>picker.click();
  picker.onchange=()=>{
    const file=picker.files?.[0];
    picker.value='';
    if(file)void start(file);
  };
  btn('paste').onclick=()=>void start(null);
  pane.ondragover=event=>{
    event.preventDefault();
    if(!group&&event.dataTransfer?.types.includes('Files'))pane.dataset.dragging='true';
  };
  pane.ondragleave=event=>{if(!pane.contains(event.relatedTarget))pane.removeAttribute('data-dragging');};
  pane.ondrop=event=>{
    event.preventDefault();
    pane.removeAttribute('data-dragging');
    const files=event.dataTransfer?.files;
    if(group){toast('请先结束当前阅读，再打开新材料。');return;}
    if(files?.length!==1){notice.textContent='请一次选择一个本机文件。';return;}
    void start(files[0]);
  };

  function resetHits(s){s.query='';s.hits=[];s.hit=-1;}
  async function turn(index,last=false){
    const s=state;
    if(!active(s)||s.working||index<0||index>=s.doc.total)return;
    s.working=true;tools();status.textContent='正在读取第 '+(index+1)+' 页…';
    try{
      const page=await s.doc.read(index);
      if(!active(s))return;
      resetHits(s);
      s.index=index;s.page=page;s.part=last?Math.max(0,page.rows.length-1):0;
      s.working=false;
      render(true);
    }catch(error){if(active(s))problem(error);}
  }
  select.onchange=()=>void turn(Number(select.value));
  btn('prev').onclick=btn('goPrev').onclick=()=>void turn(state.index-1);
  btn('next').onclick=btn('goNext').onclick=()=>void turn(state.index+1);
  btn('focus').onclick=()=>{state.focus=!state.focus;render();};
  function paragraph(delta){
    const next=state.part+delta;
    if(next<0||next>=state.page.rows.length){void turn(state.index+delta,delta<0);return;}
    state.part=next;
    resetHits(state);
    render(true);
  }
  btn('prevPart').onclick=()=>paragraph(-1);
  btn('nextPart').onclick=()=>paragraph(1);
  btn('settings').setAttribute('aria-expanded','false');
  btn('settings').onclick=()=>{
    settings.hidden=!settings.hidden;
    btn('settings').setAttribute('aria-expanded',String(!settings.hidden));
  };
  $('[data-size]').onchange=e=>{article.dataset.size=e.target.value;};
  $('[data-height]').onchange=e=>{article.dataset.height=e.target.value;};
  btn('find').onclick=()=>{
    search.hidden=!search.hidden;
    btn('find').setAttribute('aria-expanded',String(!search.hidden));
    if(search.hidden){field.value='';resetHits(state);render();}
    else field.focus();
  };
  field.oninput=()=>{
    if(state?.query){resetHits(state);render();}
  };
  // 先从当前页找，直到命中才提取下一页。可停止、双向循环，不预读全书。
  async function find(direction){
    const s=state,query=field.value.trim();
    if(!active(s)||s.working)return;
    if(!query){field.focus();status.textContent='请填写要查找的词语。';return;}
    s.working=s.searching=true;
    tools();
    let skipped=0;
    try{
      for(let offset=0;offset<=s.doc.total;offset++){
        const index=(s.index+direction*offset+s.doc.total)%s.doc.total;
        if(offset>0){
          status.textContent='正在查找第 '+(index+1)+' / '+s.doc.total+' 页…';
          if(offset%10===0)await new Promise(resolve=>setTimeout(resolve,0));
        }
        if(!active(s)||!s.searching)return;
        const page=index===s.index?s.page:await s.doc.read(index);
        if(!active(s)||!s.searching)return;
        if(page.note&&offset<s.doc.total)skipped++;
        const hits=articleHits(page.rows,query);
        const hit=!offset&&query===s.query?s.hit+direction:direction===1?0:hits.length-1;
        if(!hits[hit])continue;
        Object.assign(s,{index,page,hits,hit,query,part:hits[hit].row});
        render();
        return;
      }
      status.textContent=skipped?'可读取的页中没有找到，跳过 '+skipped+' 页无可用文字的内容。':'全文没有找到这个词语。';
    }catch(error){if(active(s))problem(error);}
    finally{
      if(active(s)){
        if(!s.searching)status.textContent='已停止查找。';
        s.searching=false;s.working=false;tools();
      }
    }
  }
  btn('stop').onclick=()=>{state.searching=false;status.textContent='正在停止…';};
  btn('before').onclick=()=>void find(-1);
  btn('after').onclick=()=>void find(1);
  field.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing){e.preventDefault();void find(e.shiftKey?-1:1);}
  };

  function selectWord(word){
    const prior=article.querySelector('.lr-word[tabindex="0"]');
    if(prior)prior.tabIndex=-1;
    word.tabIndex=0;
    word.focus({preventScroll:true});
    state.part=Number(word.parentElement.dataset.row);
  }
  function consult(word){
    selectWord(word);
    article.querySelector('.lr-selected')?.classList.remove('lr-selected');
    word.classList.add('lr-selected');
    // 查词只传被点中的英文词，绝不传入文章、文件名、搜索内容或选区。
    lookup(word.textContent);
  }
  article.onclick=e=>{
    const word=e.target.closest('.lr-word');
    if(word&&window.getSelection()?.isCollapsed!==false)consult(word);
  };
  article.onkeydown=e=>{
    const word=e.target.closest('.lr-word');
    if(!word||e.ctrlKey||e.altKey||e.metaKey||e.shiftKey)return;
    if(e.key==='Enter'||e.key===' '){e.preventDefault();consult(word);return;}
    if(e.key!=='ArrowLeft'&&e.key!=='ArrowRight')return;
    e.preventDefault();
    const list=Array.from(article.querySelectorAll('.lr-word'));
    const next=list[list.indexOf(word)+(e.key==='ArrowLeft'?-1:1)];
    if(next){selectWord(next);next.scrollIntoView({block:'nearest'});}
  };
  return close;
}
