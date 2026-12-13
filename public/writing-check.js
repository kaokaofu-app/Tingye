import {escapeHtml as esc} from './html.js';

const asset=name=>typeof __TY_ASSETS__==='undefined'?'/'+name:__TY_ASSETS__[name];
const tips={
  Agreement:['主谓一致','比对主语的单复数与动词形式。'],
  BoundaryError:['单词分合','确认这里该连写、分开写，还是使用连字符。'],
  Capitalization:['大小写','留意句首、专有名词和缩写。'],
  Grammar:['语法','结合整句检查词形与句子结构。'],
  Punctuation:['标点','看看这里的标点是否符合句意。'],
  Repetition:['重复用词','若没有刻意强调，可去掉重复部分。'],
  Spelling:['拼写','先核对词义。人名、地名和英式拼写可能被误报。'],
  Typo:['可能的笔误','检查是否打乱了字母顺序或误用了近形词。'],
  Formatting:['书写格式','检查标点和空格。'],
  WordChoice:['用词','核对上下文，留意固定搭配与近义词。'],
  WordOrder:['语序','检查修饰词和被修饰词的位置。'],
  Redundancy:['冗余表达','在不改变原意的前提下，可以尝试精简。'],
  Readability:['句子可读性','看看能否拆成两个更容易读懂的句子。'],
  Style:['表达习惯','根据语境决定是否调整，保留你的本意。']
};
export function explainWritingIssue(item,text){
  const {start,end,original,fixes}=item;
  if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||
    end>text.length||original!==text.slice(start,end)||!Array.isArray(fixes))return null;
  let tip=Object.hasOwn(tips,item.kind)?tips[item.kind]:['表达提示','请结合句意核对原文与建议。'];
  if(/^(a|an)$/i.test(original)&&/^(a|an)$/i.test(fixes[0])){
    tip=['不定冠词','看后一个词的首音。元音音素前用 an，辅音音素前用 a。'];
  }else if(/^(should|would|could|might|must) of$/i.test(original)&&/ have$/i.test(fixes[0])){
    tip=['情态动词','表达对过去的推测或遗憾时，情态动词后接 have 和过去分词。'];
  }
  // 只展示附近一句的片段。用码点切片，避免从表情符号中间截断。
  const left=text.slice(0,start).split(/[.!?。！？\n]/u).pop().trimStart();
  const right=text.slice(end).match(/^[^.!?。！？\n]*[.!?。！？]?/u)[0];
  const head=Array.from(left),tail=Array.from(right);
  return {title:tip[0],hint:tip[1],before:(head.length>42?'…':'')+head.slice(-42).join(''),
    after:tail.slice(0,50).join('')+(tail.length>50?'…':'')};
}

// 浏览器的原生编辑命令能保留快捷键撤销。不可用时回退到标准文本框 API，
// 由面板提供一步撤销；两条路径均只触发一次原有修订、暂存与字数统计逻辑。
export function replaceWritingText(edit,source,start,end,value){
  if(edit.value!==source||edit.disabled||edit.readOnly||typeof value!=='string'||
    !Number.isInteger(start)||!Number.isInteger(end)||start<0||end<start||end>source.length)return false;
  const expected=source.slice(0,start)+value+source.slice(end);
  if(expected===source||(edit.maxLength>=0&&expected.length>edit.maxLength))return false;
  edit.focus({preventScroll:true});
  if(edit.value!==source||edit.ownerDocument.activeElement!==edit)return false;
  edit.setSelectionRange(start,end);
  let notified=false;
  const notice=()=>{notified=true;};
  edit.addEventListener('input',notice);
  try{
    try{edit.ownerDocument.execCommand(value?'insertText':'delete',false,value);}catch{/* 浏览器不支持时走标准接口。 */}
    if(edit.value===source)edit.setRangeText(value,start,end,'end');
  }finally{edit.removeEventListener('input',notice);}
  if(!notified&&edit.value!==source)edit.dispatchEvent(new Event('input',{bubbles:true}));
  return edit.value===expected;
}

function styles(){
  if(document.querySelector('link[data-writing-check]'))return;
  const link=document.createElement('link');
  link.dataset.writingCheck='';link.rel='stylesheet';link.href=asset('writing-check.css');
  link.onerror=()=>link.remove();
  document.head.append(link);
}

export function mountWritingCheck({host,edit,signal}){
  if(signal.aborted)return;
  styles();
  host.classList.add('wc-box');
  host.innerHTML=`<div class="wc-bar">
    <button type="button" data-wc="run">检查英文</button>
    <span class="wc-note">本机校对 · 首次约 8 MB · 不上传</span>
    <button type="button" data-wc="undo" hidden>撤销替换</button>
    </div><p class="wc-status" role="status" aria-live="polite" aria-atomic="true"></p>
    <div class="wc-detail" role="group" aria-label="英文校对建议" hidden></div>`;
  const q=s=>host.querySelector(s),run=q('[data-wc="run"]'),undo=q('[data-wc="undo"]');
  const status=q('.wc-status'),detail=q('.wc-detail'),note=q('.wc-note');
  let worker,timeout,idle,checking=false,source=null,items=[],index=0,more=false,last=null,applying=false;
  const active=()=>!signal.aborted&&host.isConnected&&edit.isConnected;
  function release(){
    clearTimeout(timeout);clearTimeout(idle);
    worker?.terminate();worker=null;
  }
  function clear(message){
    // 已经修改、切换版本或取消时，旧版本的位置不可再用于新文。
    if(checking)release();
    checking=false;source=null;items=[];index=0;more=false;
    run.textContent='检查英文';detail.hidden=true;detail.replaceChildren();
    status.textContent=message;
  }
  function invalidate(){
    if(applying)return;
    last=null;undo.hidden=true;
    if(source!==null||status.textContent)clear('修订稿已变化，可重新检查。');
  }
  function render(){
    const current=items[index];
    if(!current){clear(more?'本组已看完，可修改后继续检查。':'本次建议已全部查看。');run.focus({preventScroll:true});return;}
    const info=explainWritingIssue(current,source);
    if(!info){clear('未能定位原句，请重新检查。');return;}
    const {original,fixes,message}=current;
    status.textContent=(more?'前 64 条 · ':'')+(index+1)+' / '+items.length+' · '+info.title;
    const buttons=fixes.map((fix,i)=>{
      const label=fix===''?'删除这处':!fix.trim()?'调整空格':'改为 <bdi lang="en">'+esc(fix)+'</bdi>';
      return `<button type="button" data-wc="apply" data-fix="${i}">${label}</button>`;
    }).join('');
    detail.innerHTML=`<div class="wc-line" lang="en" dir="auto">${esc(info.before)}<mark>${esc(original)}</mark>${esc(info.after)}</div>
      <p>${esc(info.hint)}</p>
      <div class="wc-fixes">${buttons}</div>
      <div class="wc-tools">
        <button type="button" data-wc="select">定位原句</button>
        <button type="button" data-wc="ignore">忽略这处</button>
        ${items.length>1?'<button type="button" data-wc="next">下一条</button>':''}
      </div>
      <details><summary>查看英文提示</summary><p lang="en">${esc(message)}</p></details>`;
    detail.hidden=false;
  }
  function fail(){
    release();
    clear('本地校对暂时不可用，请检查网络后重试。仍可编辑和保存修订。');
  }
  function reveal(){
    // 按钮位于长输入框下方。建议展开后仅在按钮仍在眼前时把结果带入视口，
    // 避免加载期间已返回原文或切到别处的同学被突然拉回。
    if(run.getBoundingClientRect().bottom<=0||run.getBoundingClientRect().top>=innerHeight||
      document.activeElement===edit||!run.getClientRects().length)return;
    const target=detail.hidden?status:detail;
    target.scrollIntoView({block:'nearest'});
  }
  function check(){
    const text=edit.value;
    if(!/[a-z]/i.test(text)){clear('请先在修订稿中写下英文。');return;}
    if(text.length>24000){clear('请将修订稿缩短到 24,000 个字符以内再检查。');return;}
    if(!globalThis.WebAssembly||!globalThis.Worker){
      clear('此浏览器暂不支持本机校对，仍可编辑和保存修订。');return;
    }
    clear('正在检查修订稿…');
    source=text;checking=true;
    clearTimeout(idle);
    run.textContent='取消检查';
    try{
      if(!worker){
        status.textContent='正在载入本机检查器…';
        worker=new Worker(asset('vendor/harper-worker.mjs'),{type:'module',name:'tingye-writing'});
      }
      const job=worker;
      const fresh=()=>active()&&worker===job&&checking;
      worker.onmessage=({data})=>{
        if(!fresh())return;
        clearTimeout(timeout);
        if(data?.failed||!Array.isArray(data?.items)){fail();return;}
        checking=false;
        // 只短时复用已加载的规则，关闭修订页或闲置后释放 Wasm 内存。
        idle=setTimeout(release,45000);
        if(edit.value!==source){invalidate();return;}
        run.textContent='重新检查';
        note.textContent='美式英语 · 仅供参考，不评分';
        items=data.items;more=data.more;
        if(!items.length)status.textContent='未发现明显的拼写或语法问题。请再核对句意。';
        else render();
        reveal();
      };
      worker.onmessageerror=()=>{if(fresh())fail();};
      worker.onerror=e=>{e.preventDefault();if(fresh())fail();};
      timeout=setTimeout(()=>{if(fresh()){release();clear('检查超时。请重试或缩短内容，修订稿仍然保留。');}},45000);
      worker.postMessage({text,path:asset('vendor/harper.wasm')});
    }catch{fail();}
  }
  function apply(action){
    const {before,start,end,value}=action;
    applying=true;
    let ok=false;
    try{ok=replaceWritingText(edit,before,start,end,value);}
    finally{applying=false;}
    if(!ok){invalidate();clear('无法直接替换，请确认原文后手动修改。');return;}
    clear('已替换。重新检查可继续查看建议。');
    last={before:edit.value,start,end:start+value.length,value:before.slice(start,end)};
    undo.hidden=false;
  }
  host.addEventListener('click',event=>{
    const button=event.target.closest('button[data-wc]');
    if(!button||!active())return;
    const what=button.dataset.wc;
    if(what==='run'){
      if(checking)clear('检查已取消。');
      else check();
      return;
    }
    if(what==='undo'&&last){
      const prior=last;
      apply(prior);
      if(last)clear('已撤销本次替换。');
      last=null;undo.hidden=true;return;
    }
    const item=items[index];
    if(!item||source!==edit.value){invalidate();return;}
    if(what==='select'){
      edit.focus();edit.setSelectionRange(item.start,item.end);
      // 窄屏有两层吸顶导航，最近边缘有时会把第一行留在标题后面。
      edit.scrollIntoView({block:'center'});return;
    }
    if(what==='apply'){
      const value=item.fixes[Number(button.dataset.fix)];
      apply({before:source,start:item.start,end:item.end,value});return;
    }
    if(what==='ignore'){items.splice(index,1);index=Math.min(index,items.length-1);}
    else if(what==='next')index=(index+1)%items.length;
    else return;
    render();
    (q('[data-wc="'+what+'"]')||q('[data-wc="select"]')||run).focus({preventScroll:true});
  },{signal});
  edit.addEventListener('input',invalidate,{signal});
  edit.addEventListener('revisionchange',invalidate,{signal});
  signal.addEventListener('abort',()=>{release();last=null;source=null;items=[];host.replaceChildren();},{once:true});
}
