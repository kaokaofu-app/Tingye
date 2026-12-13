import {isPaperAsset,readPdf,closeReader} from './paper-reader.js';

// 2026 年六月四级三套共用一份文档。只读完整标题之后至下一标题之前的正文，绝不渲染外来 HTML。
export function takeExample(content,heading){
  if(typeof heading!=='string'||!heading||/[\r\n]/.test(heading)||typeof content!=='string'||content.length>160000)return '';
  const lines=content.replaceAll('\r','').split('\n');
  const start=lines.findIndex(l=>l.trim()==='### '+heading);
  if(start<0||lines.some((l,i)=>i>start&&l.trim()==='### '+heading))return '';
  let end=start+1;
  while(end<lines.length&&!/^\s*#{1,6}\s/.test(lines[end]))end++;
  return lines.slice(start+1,end).join('\n').trim();
}

export function attachReference({root,part,field,paper,signal,open}){
  const printed=root.querySelector('[data-print]');
  if(!printed)return;
  const url=paper.answersUrl,heading=field.answerHeading,page=field.answerPage;
  const pdf=Number.isInteger(page)&&page>0&&url?.endsWith('.pdf');
  const canRead=['writing','translation'].includes(part)&&isPaperAsset(url)&&(pdf||heading&&url.endsWith('.md'));
  let active,revision=0,sample;
  function release(){
    if(!active)return;
    revision++;
    closeReader();
    active.querySelector('[data-fullpdf]').replaceChildren();
    active=null;
  }
  async function render(section){
    if(signal.aborted||!section.open||section===active)return;
    if(active){active.open=false;release();}
    active=section;
    const host=section.querySelector('[data-fullpdf]'),seq=++revision;
    if(section===printed)return readPdf(host,field.alternate||paper.pdf,field.page||1);
    if(pdf)return readPdf(host,url,page,part==='writing'?'写作范文':'参考译文');
    const current=()=>revision===seq&&active===section&&section.open&&!signal.aborted;
    host.textContent='正在读取本套示例…';
    try{
      const response=await fetch(url,{signal});
      if(!response.ok)throw Error();
      const text=takeExample(await response.text(),heading);
      if(!text)throw Error();
      if(!current())return;
      const content=document.createElement('div');
      content.className='original-text';content.lang='en';content.textContent=text;
      host.replaceChildren(content);
    }catch{
      if(!current())return;
      host.innerHTML='<p role="status">本题示例未能载入。</p><button type="button" class="quiet">重新载入</button>';
      host.querySelector('button').onclick=()=>{if(current()){release();render(section);}};
    }
  }
  function bind(item){
    item.addEventListener('toggle',()=>{
      if(item.open)render(item);
      else if(item===active)release();
    },{signal});
  }
  bind(printed);
  if(canRead){
    sample=document.createElement('details');
    sample.className='ref-details';sample.dataset.sample='';
    const title=part==='writing'?'参考范文':'参考译文';
    sample.innerHTML='<summary></summary><div data-fullpdf></div>';
    sample.querySelector('summary').textContent=title+(pdf?' · 第 '+page+' 页':' · 学习示例');
    // 从「看范文」直达时，先把答案放在题干上方。手机上长篇题干不能把所选答案挤到屏幕以外。
    if(open)root.prepend(sample);
    else root.append(sample);
    bind(sample);
    if(open){
      sample.open=true;
      const initialY=window.scrollY;
      render(sample).then(()=>requestAnimationFrame(()=>{
        // 只有同一份资料且用户尚未滚动时才定位，慢网加载完成后不能抢走阅读位置。
        if(signal.aborted||!sample.isConnected||!sample.open||Math.abs(window.scrollY-initialY)>8)return;
        if(sample.getBoundingClientRect().top>window.innerHeight*.32)sample.scrollIntoView({block:'start'});
      }));
    }
  }
  signal.addEventListener('abort',release,{once:true});
}
