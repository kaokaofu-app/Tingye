import {Parser} from './vendor/papaparse.mjs';
import {wordKey} from './word-review.mjs';
import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {getLexicon,suggestions} from './lexicon.mjs';

const maxBytes=4*1024*1024,maxRows=5000,maxColumns=32;
const encodings={'auto':'自动识别','utf-8':'UTF-8','gb18030':'GB18030 / GBK','utf-16le':'UTF-16 LE','utf-16be':'UTF-16 BE'};
const separators={auto:'自动识别',tab:'制表符',comma:'逗号',semicolon:'分号',pipe:'竖线',space:'空格'};
const delimiters={tab:'\t',comma:',',semicolon:';',pipe:'|',space:' '};
const tooMany='每次最多导入 5,000 条记录，请拆分文件。';
const terms=new Set('word words term expression phrase vocabulary english englishword front question 英文 英语 单词 英文单词 英文词汇 生词 词条 词汇 短语 单词或短语 英文单词或短语 原文 正面 拼写'.split(' '));
const meanings=new Set('meaning meanings definition definitions translation translations gloss chinese chinesetranslation explanation back answer 释义 中文 中文解释 中文释义 中文翻译 中文意思 中文含义 意思 解释 词义 翻译 单词释义 释意 译文 背面'.split(' '));

function sizeCheck(size){
  if(!size)throw Error('文件为空，请选择有内容的词表。');
  if(size>maxBytes)throw Error('文件超过 4 MB，请拆分后再导入。');
}
export function decodeWordFile(bytes,encoding='auto'){
  sizeCheck(bytes.byteLength);
  if(!Object.hasOwn(encodings,encoding))throw Error('请选择文件编码。');
  // 严格解码，不能让替换字符悄悄进入释义。带 BOM 时优先使用明确的编码，
  // 无标记且 UTF-8 解码失败时再尝试国内旧版表格软件常用的 GB18030。
  let candidates=[encoding];
  if(encoding==='auto'){
    const [a,b,c]=bytes;
    candidates=a===255&&b===254?['utf-16le']:a===254&&b===255?['utf-16be']:
      a===239&&b===187&&c===191?['utf-8']:['utf-8','gb18030'];
  }
  for(const name of candidates){
    let text;
    try{text=new TextDecoder(name,{fatal:true}).decode(bytes);}
    catch{continue;}
    if(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)){
      throw Error('文件含有不可读字符，请核对编码或另存为纯文本词表。');
    }
    return {encoding:name,text:text.replace(/\r\n?/g,'\n')};
  }
  throw Error('无法按当前编码读取，请尝试 UTF-8 或 GB18030。');
}

function directives(text){
  const meta=Object.create(null);
  let start=0;
  // 仅消费文件最前面的已知元数据。像 #include 那样的词仍是正文。
  for(let i=0;i<32;i++){
    const end=text.indexOf('\n',start);
    if(end<0||end-start>2048)break;
    const line=text.slice(start,end);
    const pair=/^#(separator|html|deck|notetype|tags|columns|guid column|tags column|deck column|notetype column):(.*)$/i.exec(line);
    if(pair)meta[pair[1].toLowerCase()]=pair[2].trim();
    else if(/^sep=[,;|\t]$/i.test(line))meta.separator=line[4];
    else if(line.trim())break;
    start=end+1;
  }
  return {meta,body:text.slice(start)};
}

function heading(row){
  const names=row.map(x=>x.slice(0,65).trim().toLowerCase().replace(/[\s_/-]+/g,''));
  const term=names.findIndex(n=>terms.has(n));
  const meaning=names.findIndex(n=>meanings.has(n));
  return {term,meaning,recognized:term>=0&&meaning>=0};
}
function splitRows(text,separator,sample=false){
  const rows=[];
  const parser=new Parser({
    delimiter:delimiters[separator],newline:'\n',fastMode:false,
    step({data,errors}){
      if(errors.length&&!sample)throw Error('第 '+(rows.length+1)+' 条记录附近的引号不完整，请核对分隔符或补齐引号。');
      let row=data[0];
      if(!row||row.every(cell=>!cell.trim()))return;
      if(separator==='space'){
        // 纯文本中保留英文短语。优先按中文释义的起点分隔，其次按首个空格。
        const fields=row.filter(Boolean);
        const chinese=fields.findIndex((value,i)=>i>0&&/^[\u3400-\u9fff]/.test(value));
        const pos=chinese<1?1:chinese;
        row=fields.length<2?fields:[fields.slice(0,pos).join(' '),fields.slice(pos).join(' ')];
      }
      if(!sample&&row.length>maxColumns)throw Error('词表超过 32 列，请检查分隔符或只保留需要的列。');
      rows.push(row);
      if(sample&&rows.length>=12)parser.abort();
      if(!sample&&rows.length>maxRows+1)throw Error(tooMany);
    }
  });
  parser.parse(text);
  return rows;
}
function commonWidth(rows){
  const counts=new Map();
  for(const row of rows)counts.set(row.length,(counts.get(row.length)||0)+1);
  let best=1,most=0;
  for(const [width,count] of counts)if(width>=2&&count>most){best=width;most=count;}
  return best;
}
function detectSeparator(body,hint){
  for(const [name,character] of Object.entries(delimiters)){
    if(hint===character||hint?.toLowerCase()===name)return name;
  }
  const sample=body.slice(0,32768);
  let best='tab',score=0;
  for(const [name,character] of Object.entries(delimiters)){
    if(!sample.includes(character))continue;
    const rows=splitRows(sample,name,true);
    const width=commonWidth(rows);
    if(width<2)continue;
    const stable=rows.filter(r=>r.length===width).length/rows.length;
    const recognized=heading(rows[0]).recognized;
    // 双列词表中可能同时出现逗号和制表符。先看表头和列数是否稳定，
    // 再取真正的分隔符，避免把短语中的空格或释义里的逗号拆开。
    const paired=rows.filter(([a,b])=>/[a-z]/i.test(a)&&!/[,;|\t\u3400-\u9fff]/.test(a)&&
      /[\u3400-\u9fff]/.test(b||'')).length;
    const punctuation=rows.filter(([a])=>/[,;|\t]/.test(a)).length;
    const weight=(recognized?4:0)+stable+(name==='tab'?0.4:name==='space'?-0.7:0)+
      (paired*0.85-punctuation*0.15)/rows.length;
    if(weight>score){best=name;score=weight;}
  }
  return best;
}

export function parseWordFile(bytes,{encoding='auto',separator='auto',allowSingle=false}={}){
  const decoded=decodeWordFile(bytes,encoding);
  const {body,meta}=directives(decoded.text);
  if(!body.trim())throw Error('没有找到词条，请确认文件内容。');
  if(separator==='auto'){
    separator=detectSeparator(body,meta.separator);
    // 英文短语中的空格不一定是分栏符。纯英文单列先当整行词头。
    if(allowSingle&&separator==='space'&&!/[\u3400-\u9fff]/.test(body))separator='tab';
  }
  if(!Object.hasOwn(delimiters,separator))throw Error('请选择分隔符。');
  // 入站字节、记录数和列数分别限制，避免对超长的分隔符串构造超大行数组。
  if(body.split('\n',25001).length>25000)throw Error('文件中的行数过多，请拆分文件。');
  if(body.split(delimiters[separator],180001).length>180000)throw Error('分隔符过多，请检查文件或更换分隔符。');
  const rows=splitRows(body,separator);
  if(!rows.length)throw Error('没有找到词条，请确认文件内容。');
  if(allowSingle&&rows.every(row=>row.length<=2)){
    for(const row of rows)if(row.length===1)row.push('');
  }
  const width=commonWidth(rows);
  if(width<2)throw Error('没有找到两列，请更换分隔符或检查词表。');
  const labels=meta.columns?.split(delimiters[separator]);
  const head=heading(labels||rows[0]);
  const header=!labels&&(head.recognized||(allowSingle&&head.term===0&&!rows[0][1]&&rows.length>1));
  // 边界上的 5,001 行可能包含第三方自定义的表头。保留映射界面，
  // 在用户确认首行用途后再按实际数据条数拦截。
  const columns=Math.max(...rows.map(row=>row.length));
  const first=rows[Number(header)]||rows[0];
  const reverse=/[\u3400-\u9fff]/.test(first[0])&&/[a-z]/i.test(first[1]||'')&&!/[\u3400-\u9fff]/.test(first[1]);
  const term=head.recognized&&head.term<columns?head.term:Number(reverse);
  const meaning=head.recognized&&head.meaning<columns?head.meaning:term===0?1:0;
  return {rows,columns,width,labels,header,term,meaning,encoding:decoded.encoding,separator,
    html:meta.html?.toLowerCase()==='true',ownAnki:meta.deck==='听页 · 生词',
    ownCsv:separator==='comma'&&body.startsWith('英文,释义\n')};
}

// 不用 DOM 解释外部文件的 HTML，避免即使在离屏节点上也触发图片等下载。
// 先消除标签，再还原实体，以保留听页导出的字面量 <、>、[sound:...] 等。
function unformat(text,withoutSource){
  if(withoutSource){
    const origin=text.lastIndexOf('<br><br><small>');
    if(origin>=0&&text.endsWith('</small>'))text=text.slice(0,origin);
  }
  const entities={amp:'&',gt:'>',lt:'<',quot:'"',apos:"'",nbsp:' '};
  return text.replace(/<br\s*\/?>|<\/(?:div|p|li)>/gi,'\n').replace(/<[a-z!/?][^<>]{0,2048}>/gi,'')
    .replace(/&(amp|gt|lt|quot|apos|nbsp|#\d{1,7}|#x[0-9a-f]{1,6});/gi,(whole,key)=>{
      if(key[0]!=='#')return entities[key.toLowerCase()];
      const n=key[1].toLowerCase()==='x'?parseInt(key.slice(2),16):Number(key.slice(1));
      return n>0x10ffff||n>=0xd800&&n<=0xdfff?whole:String.fromCodePoint(n);
    });
}
const formula=/^[\s\u200b-\u200f\ufeff]*[=+\-@＝＋－＠]/u;
function field(raw,table,back){
  if(table.html)return unformat(raw,back&&table.ownAnki).trim();
  // 与 wordsCsv 配对，只在听页原表头下移除导出时增加的保护前缀。
  if(table.ownCsv&&raw.startsWith("'")&&(formula.test(raw.slice(1))||/^'[\n\t]/.test(raw)))return raw.slice(1).trim();
  return raw.trim();
}
export function previewWordImport(table,current,{header=table.header,term=table.term,meaning=table.meaning,lookup}={}){
  if(term===meaning)throw Error('单词和释义需要选择不同的列。');
  if(![term,meaning].every(n=>Number.isInteger(n)&&n>=0&&n<table.columns))throw Error('请选择有效的列。');
  const start=Number(!!header);
  if(table.rows.length-start>maxRows)throw Error(tooMany);
  const existing=new Set(Object.keys(current).map(k=>wordKey(k).normalize('NFC')));
  const entries=[],seen=new Set(),issues=new Map();
  const width=header?table.rows[0].length:table.width;
  function skip(reason,i){
    if(!issues.has(reason))issues.set(reason,{reason,count:0,records:[]});
    const issue=issues.get(reason);
    issue.count++;
    if(issue.records.length<3)issue.records.push(i+1);
  }
  for(let i=start;i<table.rows.length;i++){
    const row=table.rows[i];
    if(row.length!==width||row[term]===undefined||row[meaning]===undefined){skip('列数不一致',i);continue;}
    const t=field(row[term],table,false);
    const m=field(row[meaning],table,true)||(t.length<=120&&lookup?lookup(t):'');
    if(!t||(!m&&!lookup)){skip('单词或释义为空',i);continue;}
    if(t.length>120||m.length>240){skip('单词超过 120 字或释义超过 240 字',i);continue;}
    const key=wordKey(t).normalize('NFC');
    if(['constructor','prototype','__proto__'].includes(key)||/[\0\r\n]/.test(t)||m.includes('\0')){
      skip('包含保留名称或无效字符',i);continue;
    }
    const dangerous=table.html?!table.ownAnki&&(formula.test(t)||formula.test(m)):
      formula.test(row[term])||formula.test(row[meaning]);
    if(dangerous){skip('疑似电子表格公式',i);continue;}
    if(existing.has(key)){skip('生词本已有',i);continue;}
    if(seen.has(key)){skip('文件内重复',i);continue;}
    seen.add(key);
    entries.push({term:t,meaning:m});
  }
  return {entries,issues:[...issues.values()],skipped:table.rows.length-start-entries.length};
}

function loadStyle(){
  if(document.querySelector('link[data-word-import-style]'))return;
  const link=document.createElement('link');
  link.rel='stylesheet';
  link.dataset.wordImportStyle='';
  link.href=typeof __TY_ASSETS__==='undefined'?'/word-import.css':__TY_ASSETS__['word-import.css'];
  link.onerror=()=>link.remove();
  document.head.append(link);
}
const options=map=>Object.entries(map).map(([key,label])=>'<option value="'+key+'">'+esc(label)+'</option>').join('');
const pageSize=4;
export function openWordImport({dialog,openModal,closeModal,toast,words,commitBatch,isVisible,onDone}){
  if(!isVisible())return;
  loadStyle();
  openModal('word-import','导入生词',`<form id="word-import" autocomplete="off">
    <div class="wi-pick">
      <input type="file" hidden accept=".csv,.tsv,.txt" aria-label="选择词表文件">
      <button type="button" class="outline" data-wi="choose">${icon('file',18)}<span>选择文件</span></button>
      <span data-wi="filename">CSV、TSV 或 TXT<br>上限 4 MB · 5,000 词</span>
    </div>
    <details data-wi="paste"><summary>粘贴单词或表格</summary>
      <label class="field"><textarea data-wi="text" rows="4" maxlength="500000" placeholder="每行一个词或短语，可在制表符后面填写中文" aria-label="粘贴词表"></textarea></label>
      <button class="outline" type="button" data-wi="read">预览词表</button>
    </details>
    <p class="dialog-copy" data-wi="guide">只在本机读取。可以只给英文，空白释义会尝试从图册和词典补齐。</p>
    <details data-wi="format" hidden>
      <summary>文件格式</summary>
      <div class="wi-pair">
        <label class="field">文件编码<select name="encoding">${options(encodings)}</select></label>
        <label class="field">分隔符<select name="separator">${options(separators)}</select></label>
      </div>
    </details>
    <section data-wi="mapping" hidden>
      <div class="wi-pair">
        <label class="field">单词列<select name="term"></select></label>
        <label class="field">释义列<select name="meaning"></select></label>
      </div>
      <label class="wi-header"><input name="header" type="checkbox">首行是标题</label>
    </section>
    <section data-wi="preview" hidden>
      <div class="wi-total"><strong role="status"></strong>
        <span><button type="button" class="quiet" data-wi="prev" aria-label="上一页预览">${icon('left',16)}</button>
        <small data-wi="range"></small>
        <button type="button" class="quiet" data-wi="next" aria-label="下一页预览">${icon('right',16)}</button></span>
      </div>
      <div class="wi-sample" data-wi="sample"></div>
      <details data-wi="skips" hidden><summary></summary><ul></ul></details>
    </section>
    <p class="word-status" role="alert"></p>
    <p class="dialog-copy" data-wi="policy" hidden>只添加新词，已有释义和复习进度保持不变。</p>
    <div class="dialog-actions">
      <button type="button" class="quiet" data-wi="cancel">取消</button>
      <button type="submit" class="primary" disabled>确认导入</button>
    </div>
  </form>`);
  const form=dialog.querySelector('#word-import');
  const ui=name=>form.querySelector('[data-wi="'+name+'"]');
  const fileInput=form.querySelector('[type=file]'),submit=form.querySelector('[type=submit]');
  const {encoding,separator,term,meaning,header}=form.elements;
  const message=form.querySelector('[role=alert]'),preview=ui('preview'),mapping=ui('mapping'),format=ui('format');
  let bytes=null,table=null,result=null,page=0,version=0,saving=false;
  let chart,lexicon;
  const owns=()=>dialog.open&&form.isConnected&&dialog.contains(form)&&isVisible();
  function clearPreview(){
    result=null;
    preview.hidden=true;
    submit.disabled=true;
    submit.textContent='确认导入';
    message.textContent='';
  }
  function showPage(){
    const start=page*pageSize,end=Math.min(start+pageSize,result.entries.length);
    ui('range').textContent=(start+1)+'–'+end+' / '+result.entries.length;
    ui('range').parentElement.hidden=result.entries.length<=pageSize;
    ui('prev').disabled=!page;
    ui('next').disabled=end===result.entries.length;
    ui('sample').innerHTML=result.entries.slice(start,end).map((row,i)=>
      '<div><strong lang="en">'+esc(row.term)+'</strong>'+(row.meaning?'<span>'+esc(row.meaning)+'</span>':
        '<input aria-label="补充释义 '+esc(row.term)+'" data-fill="'+(i+start)+'" placeholder="请补充释义" maxlength="240">')+'</div>').join('');
  }
  function summary(){
    const missing=result.entries.filter(r=>!r.meaning).length;
    const matched=result.entries.filter(r=>chart?.has(wordKey(r.term))).length;
    const count=result.entries.length;
    preview.querySelector('[role=status]').textContent=count?'新词 '+count+(matched?' · 图解 '+matched:'')+(missing?' · 待补 '+missing:''):'没有可添加的新词';
    submit.disabled=!count||!!missing;
    submit.textContent=missing?'请先补齐释义':'导入 '+count+' 个词';
  }
  ui('sample').oninput=event=>{
    if(!result||!event.target.matches('input[data-fill]'))return;
    result.entries[Number(event.target.dataset.fill)].meaning=event.target.value.trim();
    summary();
  };
  function remap(){
    if(!table||saving||!owns())return;
    clearPreview();
    try{
      result=previewWordImport(table,words(),{term:Number(term.value),meaning:Number(meaning.value),header:header.checked,
        lookup:t=>chart?.get(wordKey(t))||(lexicon&&suggestions(lexicon,t)[0]?.meaning)||''});
      // 先展示缺失行，用户在预览内补齐，绝不把假释义写入复习记录。
      result.entries.sort((a,b)=>Number(!!a.meaning)-Number(!!b.meaning));
    }catch(error){message.textContent=error.message;return;}
    const {entries,issues,skipped}=result;
    preview.hidden=false;
    page=0;
    showPage();
    summary();
    const skips=ui('skips');
    skips.hidden=!skipped;
    skips.open=!entries.length;
    skips.querySelector('summary').textContent='将跳过 '+skipped+' 条记录';
    skips.querySelector('ul').innerHTML=issues.map(({reason,count,records})=>
      '<li>'+esc(reason)+' · '+count+' 条（第 '+records.join('、')+(count>records.length?' 等':'')+' 条）</li>').join('');
  }
  function parse(){
    if(!bytes||saving||!owns())return;
    clearPreview();
    mapping.hidden=true;
    table=null;
    try{
      table=parseWordFile(bytes,{encoding:encoding.value,separator:separator.value,allowSingle:true});
    }catch(error){
      format.querySelector('summary').textContent='调整文件格式';
      format.open=true;
      message.textContent=error.message;
      return;
    }
    format.querySelector('summary').textContent=encodings[table.encoding]+' · '+separators[table.separator]+'分隔';
    const names=table.labels||table.rows[0];
    const columns=Array.from({length:table.columns},(_,i)=>{
      const text=(names[i]||'').trim();
      const sample=text?' · '+text.slice(0,18)+(text.length>18?'…':''):'';
      return '<option value="'+i+'">'+(i+1)+esc(sample)+'</option>';
    }).join('');
    term.innerHTML=meaning.innerHTML=columns;
    term.value=String(table.term);
    meaning.value=String(table.meaning);
    header.checked=table.header;
    mapping.hidden=false;
    remap();
  }
  async function read(file){
    if(!file||saving||!owns())return;
    // 文件被替换或弹窗关闭时，旧的异步读取不得恢复已取消的预览。
    const ticket=++version;
    clearPreview();
    table=bytes=null;
    format.hidden=mapping.hidden=true;
    format.open=false;
    encoding.value=separator.value='auto';
    ui('guide').hidden=ui('policy').hidden=true;
    ui('filename').textContent=file.name;
    ui('choose').querySelector('span').textContent='重新选择';
    try{
      if(!/\.(?:csv|tsv|txt)$/i.test(file.name))throw Error('请选择 CSV、TSV 或 TXT 文件。');
      sizeCheck(file.size);
    }catch(error){message.textContent=error.message;return;}
    let buffer;
    try{
      message.textContent='正在整理词条…';
      const loaded=await Promise.all([file.arrayBuffer(),window.TingAtlas?.glossary().catch(()=>null),getLexicon().catch(()=>null)]);
      if(ticket!==version||!owns())return;
      [buffer,chart,lexicon]=loaded;
    }
    catch{
      if(ticket===version&&owns())message.textContent='无法读取这个文件，请重新选择本机文件。';
      return;
    }
    if(ticket!==version||!owns())return;
    bytes=new Uint8Array(buffer);
    format.hidden=ui('policy').hidden=false;
    parse();
  }
  ui('choose').onclick=()=>fileInput.click();
  ui('read').onclick=()=>read(new File([ui('text').value],'粘贴的词表.txt',{type:'text/plain'}));
  ui('text').oninput=()=>{if(!saving){version++;bytes=table=null;clearPreview();format.hidden=mapping.hidden=true;}};
  fileInput.onchange=()=>{
    const file=fileInput.files?.[0];
    fileInput.value='';
    void read(file);
  };
  ui('cancel').onclick=()=>{version++;closeModal();};
  encoding.onchange=separator.onchange=parse;
  term.onchange=meaning.onchange=header.onchange=remap;
  ui('prev').onclick=()=>{if(page>0){page--;showPage();}};
  ui('next').onclick=()=>{if(result&&(page+1)*pageSize<result.entries.length){page++;showPage();}};
  form.onsubmit=async event=>{
    event.preventDefault();
    if(saving||!owns()||!result?.entries.length||submit.disabled)return;
    saving=true;
    const ticket=version;
    const canWrite=()=>ticket===version&&saving&&owns();
    const controls=form.querySelectorAll('select,input,textarea,[data-wi=read],[data-wi=choose],button[type=submit]');
    for(const el of controls)el.disabled=true;
    form.setAttribute('aria-busy','true');
    submit.textContent='正在导入…';
    message.textContent='';
    let outcome;
    try{
      // 只提交预览通过的两列。持久化层持锁后再检查页面归属及并发新增的重复词。
      outcome=await commitBatch(result.entries,canWrite);
    }catch(error){
      if(canWrite())message.textContent=error.message||'未能保存，请检查浏览器存储空间后重试。';
    }finally{
      if(canWrite()){
        for(const el of controls)el.disabled=false;
        form.removeAttribute('aria-busy');
        submit.textContent='导入 '+result.entries.length+' 个词';
      }
      saving=false;
    }
    if(!outcome||ticket!==version||!owns())return;
    const skipped=outcome.skipped+result.skipped;
    closeModal();
    onDone();
    toast('已添加 '+outcome.added+' 个生词'+(skipped?'，跳过 '+skipped+' 条':''));
  };
  ui('choose').focus();
}
