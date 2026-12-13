// 点词只作用于交卷后的正文。关闭时还原纯文本，不改变试题或提交记录。
const pattern=/[a-z]+(?:['’-][a-z]+)*/gi;
const sources='.original-text, .bank-words span[lang=en], .inline-opt span[lang=en], .inline-match > span, .read-item legend';
let sentences;
export function quoteAt(text,left,right){
  let from=0,to=text.length;
  if(typeof Intl.Segmenter==='function'){
    sentences??=new Intl.Segmenter('en',{granularity:'sentence'});
    const found=sentences.segment(text).containing(left);
    if(found){from=found.index;to=Math.max(right,found.index+found.segment.length);}
  }else{
    const parts=text.slice(0,left).split(/[.!?\n]\s*/);
    from=left-parts.at(-1).length;
    const pos=text.slice(right).search(/[.!?\n](?:\s|$)/);
    if(pos>=0)to=right+pos+1;
  }
  // 极长句只截取附近原文。保留本次点击的确切词位，避免重复词总是指向第一处。
  if(to-from>600){
    from=Math.max(from,left-220);
    to=Math.min(to,from+600);
    if(from>0&&/\S/.test(text[from-1]))from+=text.slice(from,left).search(/\s/)>=0?text.slice(from,left).search(/\s/):0;
    if(to<text.length&&/\S/.test(text[to]))to=right+text.slice(right,to).replace(/\s+\S*$/,'').length;
  }
  const excerpt=text.slice(from,to);
  return {text:excerpt.trim(),start:left-from-(excerpt.length-excerpt.trimStart().length)};
}

export function attachReadingWords({root,paper,title,signal,start=false,open}){
  const blocks=root.querySelector('.reading-blocks');
  if(!blocks||!open)return;
  const source=new WeakMap();
  const switcher=document.createElement('div');
  switcher.className='reading-switch';
  switcher.innerHTML='<button type="button" class="quiet" aria-pressed="false">点词查义</button><small></small>';
  blocks.before(switcher);
  const button=switcher.querySelector('button'),description=switcher.querySelector('small');
  let active=false;
  const groups=Array.from(blocks.children);
  function render(detail){
    if(!active||!detail.open||detail.hasAttribute('data-point'))return;
    detail.dataset.point='';
    let first=true;
    const block=paper.reading.blocks[groups.indexOf(detail)];
    if(!block)return;
    for(const target of detail.querySelectorAll(sources)){
      const text=target.textContent;
      if(target.children.length)continue;
      const n=Number(target.closest('[id^=paper-q-]')?.id.slice(8))||block.questions[0].n;
      const contents=document.createDocumentFragment();
      let end=0;
      for(const m of text.matchAll(pattern)){
        if(m[0].length>120||/^[A-Z]$/.test(m[0])&&m[0]!=='I')continue;
        contents.append(text.slice(end,m.index));
        const el=document.createElement('span');
        el.setAttribute('role','button');
        el.tabIndex=first?0:-1;first=false;
        el.className='reading-term';
        el.textContent=m[0];contents.append(el);
        end=m.index+m[0].length;
        source.set(el,{text,at:m.index,end,n,block});
      }
      if(end){contents.append(text.slice(end));target.replaceChildren(contents);}
    }
  }
  function toggle(on){
    active=on;
    button.setAttribute('aria-pressed',String(active));
    description.textContent=active?'点单词查看释义，方向键移到相邻词。':'可查正文、题干和选项。';
    for(const detail of groups){
      if(active)render(detail);
      else if(detail.hasAttribute('data-point')){
        for(const t of detail.querySelectorAll(sources)){
          if(t.querySelector('.reading-term'))t.textContent=t.textContent;
        }
        delete detail.dataset.point;
      }
    }
  }
  const focusTerm=(detail,el)=>{
    const prev=detail.querySelector('.reading-term[tabindex="0"]');
    if(prev!==el){
      if(prev)prev.tabIndex=-1;
      el.tabIndex=0;
    }
    el.focus({preventScroll:true});
  };
  function activate(el){
    const item=source.get(el);
    if(!active||!item||signal.aborted)return;
    focusTerm(el.closest('details'),el);
    const {text,at,end,n,block}=item;
    const context={paper:paper.id,number:n,...quoteAt(text,at,end)};
    open(text.slice(at,end),context,title+' · '+block.name);
  }
  button.addEventListener('click',()=>toggle(!active),{signal});
  for(const detail of groups)detail.addEventListener('toggle',()=>render(detail),{signal});
  blocks.addEventListener('click',e=>{
    if(!active||!source.has(e.target)||!window.getSelection()?.isCollapsed)return;
    e.preventDefault();
    activate(e.target);
  },{signal});
  blocks.addEventListener('keydown',e=>{
    if(!active||!source.has(e.target)||e.ctrlKey||e.altKey||e.metaKey)return;
    if(e.key==='Enter'||e.key===' '){
      e.preventDefault();activate(e.target);return;
    }
    if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;
    e.preventDefault();
    const detail=e.target.closest('details');
    const list=Array.from(detail.querySelectorAll('.reading-term'));
    const index=e.key==='Home'?0:e.key==='End'?list.length-1:list.indexOf(e.target)+(e.key==='ArrowLeft'?-1:1);
    if(list[index]){focusTerm(detail,list[index]);list[index].scrollIntoView({block:'nearest'});}
  },{signal});
  toggle(start);
  if(start)requestAnimationFrame(()=>{
    if(!signal.aborted&&button.isConnected){
      const item=groups.find(d=>d.open);
      const first=item?.querySelector('.reading-term');
      if(first)first.focus({preventScroll:true});
      else button.focus({preventScroll:true});
      switcher.scrollIntoView({block:'start'});
    }
  });
}
