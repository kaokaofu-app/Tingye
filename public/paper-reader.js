import {icon} from './icons.js';

let release;
export function closeReader() {
  release?.();
  release=null;
}

// 原卷和配套答案都来自服务端自己的素材目录，备份或异常题目字段不能把阅读器指向站外资源。
export const isPaperAsset=url=>typeof url==='string'&&/^\/paper-files\/[a-f0-9]{40,64}\.(pdf|md)$/.test(url);

export async function readPdf(container,url,startPage=1,kind='原卷') {
  closeReader();
  if(!isPaperAsset(url)||!url.endsWith('.pdf')){
    container.innerHTML='<p role="status">这个科目暂时没有可打开的原卷。</p>';
    return;
  }
  container.innerHTML=`<div class="pdf-tools">
    <div class="pdf-paging" role="group" aria-label="原卷翻页">
      <button type="button" data-prev disabled aria-label="上一页" title="上一页">${icon('left',18)}</button>
      <select aria-label="原卷页码" disabled></select><span data-count></span>
      <button type="button" data-next disabled aria-label="下一页" title="下一页">${icon('right',18)}</button>
    </div>
    <div class="pdf-zoom" role="group" aria-label="原卷缩放">
      <button type="button" data-out disabled aria-label="缩小" title="缩小"><span aria-hidden="true">−</span></button>
      <button type="button" data-fit disabled title="适应宽度" aria-label="100% · 适应宽度">100%</button>
      <button type="button" data-in disabled aria-label="放大" title="放大">${icon('plus',18)}</button>
    </div>
    <a target="_blank" rel="noopener">打开 PDF ${icon('link',16)}</a>
  </div>
  <div class="pdf-note"><span role="status"></span><button type="button" data-retry-pdf hidden>重试</button></div>
  <div class="pdf-canvas" hidden tabindex="0" role="region" aria-label="印刷原卷"></div>`;
  const one=s=>container.querySelector(s);
  // 同一阅读器还能看范文和译文。读屏用户需要知道当前翻动的是哪一册。
  if(kind!=='原卷')for(const node of container.querySelectorAll('[aria-label]')){
    node.setAttribute('aria-label',node.getAttribute('aria-label').replace(/(?:印刷)?原卷/g,kind));
  }
  const stage=one('.pdf-canvas'),note=one('[role=status]'),retry=one('[data-retry-pdf]');
  const select=one('select'),link=one('a');
  const modes=[100,125,150,175,200,250,300];
  let zoom=0,pageNo=Number.isSafeInteger(startPage)&&startPage>0?startPage:1;
  let source,doc,task,observer,timer,version=0,closed=false;
  const stop=()=>{
    closed=true;version++;
    clearTimeout(timer);observer?.disconnect();
    task?.cancel();source?.destroy().catch(()=>{});
    // 播放页跳转时立即释放画布位图，手机上不会让上一份试卷占住显存。
    stage.replaceChildren();
  };
  release=stop;
  note.textContent='正在打开'+kind+'…';
  link.href=url+'#page='+pageNo;

  function updateTools(){
    select.value=String(pageNo);
    select.disabled=false;
    one('[data-prev]').disabled=pageNo===1;
    one('[data-next]').disabled=pageNo===doc.numPages;
    one('[data-out]').disabled=zoom===0;
    one('[data-in]').disabled=zoom===modes.length-1;
    const fit=one('[data-fit]');
    fit.disabled=zoom===0;
    fit.textContent=modes[zoom]+'%';
    fit.setAttribute('aria-label',fit.textContent+' · 适应宽度');
    link.href=url+'#page='+pageNo;
  }
  function failed(){
    if(closed)return;
    stage.setAttribute('aria-busy','false');
    stage.hidden=true;
    note.textContent=doc?'第 '+pageNo+' 页暂时无法显示。':kind+'暂时无法显示，可在新窗口打开 PDF。';
    retry.hidden=false;
  }
  let frameWidth=0;
  async function draw(n=pageNo){
    if(closed||!doc)return;
    const request=++version;
    // 同一页也可能收到多次缩放和窗口变化。旧任务渲染完毕不得覆盖最后一次操作。
    task?.cancel();
    const changePage=pageNo!==n,old=stage.querySelector('canvas');
    const center=old&&!changePage ? [
      (stage.scrollLeft+stage.clientWidth/2)/stage.scrollWidth,
      (stage.scrollTop+stage.clientHeight/2)/stage.scrollHeight
    ]:null;
    if(changePage)stage.replaceChildren();
    pageNo=Math.max(1,Math.min(doc.numPages,n));
    updateTools();retry.hidden=true;
    stage.hidden=false;
    stage.setAttribute('aria-busy','true');
    if(!old||changePage)note.textContent='正在载入第 '+pageNo+' 页…';
    try{
      const page=await doc.getPage(pageNo);
      if(request!==version)return;
      const natural=page.getViewport({scale:1});
      frameWidth=stage.clientWidth;
      const width=Math.max(240,frameWidth)*modes[zoom]/100;
      // 显示宽度与像素密度分离。大屏幕放大时单张画布不超过 800 万像素，避免手机内存峰值过高。
      const scale=Math.min(width/natural.width*Math.max(1.6,devicePixelRatio||1),
        Math.sqrt(8e6/(natural.width*natural.height)),4096/natural.width,4096/natural.height);
      const viewport=page.getViewport({scale});
      const canvas=document.createElement('canvas');
      canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
      canvas.style.width=modes[zoom]+'%';
      canvas.setAttribute('role','img');
      canvas.setAttribute('aria-label',(kind==='原卷'?'印刷原卷':kind)+'第 '+pageNo+' 页，共 '+doc.numPages+' 页');
      task=page.render({canvas,viewport});
      await task.promise;
      if(request!==version)return;
      stage.replaceChildren(canvas);
      // 放大时保持当前阅读中心；切到新页才回到页首。
      stage.scrollLeft=center?stage.scrollWidth*center[0]-stage.clientWidth/2:0;
      stage.scrollTop=center?stage.scrollHeight*center[1]-stage.clientHeight/2:0;
      stage.setAttribute('aria-busy','false');
      note.textContent='';
    }catch(e){
      if(request===version&&e?.name!=='RenderingCancelledException')failed();
    }
  }
  retry.onclick=()=>{
    if(doc)draw();
    else readPdf(container,url,pageNo,kind);
  };
  try{
    const pdf=await import('./vendor/pdfjs/pdf.min.mjs');
    if(closed)return;
    pdf.GlobalWorkerOptions.workerSrc=typeof __TY_ASSETS__==='undefined'?'/vendor/pdfjs/pdf.worker.min.mjs':__TY_ASSETS__['vendor/pdfjs/pdf.worker.min.mjs'];
    source=pdf.getDocument({url,isEvalSupported:false,useSystemFonts:true,disableAutoFetch:true,disableStream:true});
    doc=await source.promise;
    if(closed)return;
    select.replaceChildren(...Array.from({length:doc.numPages},(_,i)=>new Option(String(i+1),String(i+1))));
    one('[data-count]').textContent='/ '+doc.numPages;
    select.onchange=()=>draw(Number(select.value));
    one('[data-prev]').onclick=()=>draw(pageNo-1);
    one('[data-next]').onclick=()=>draw(pageNo+1);
    one('[data-in]').onclick=()=>{zoom++;draw();};
    one('[data-out]').onclick=()=>{zoom--;draw();};
    one('[data-fit]').onclick=()=>{zoom=0;draw();};
    await draw();
    if(closed||typeof ResizeObserver==='undefined')return;
    observer=new ResizeObserver(()=>{
      if(closed||!stage.clientWidth||frameWidth===stage.clientWidth)return;
      clearTimeout(timer);
      timer=setTimeout(()=>{if(!closed&&stage.clientWidth&&frameWidth!==stage.clientWidth)draw();},140);
    });
    observer.observe(stage);
  }catch{failed();}
}
