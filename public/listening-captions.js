// 桌面画中画与网页字幕共用主页面的播放器；小窗只持有文字和控制按钮。
const css = `
  :host{color-scheme:light dark;box-sizing:border-box;display:block;color:var(--text,#292722);
    background:var(--surface,#f1e7de);font:15px/1.55 -apple-system,"Segoe UI",system-ui,sans-serif}
  :host([data-inline]){position:fixed;z-index:20;bottom:max(16px,env(safe-area-inset-bottom));right:16px;
    width:min(32rem,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;
    border:1px solid var(--hairline,#ded4c9);border-radius:16px}
  section{padding:8px 12px} header,footer{display:flex;flex-wrap:wrap;gap:4px;align-items:center}
  [hidden]{display:none!important} header{gap:2px} header strong{margin-right:auto}
  p{margin:.1em 0 .3em;overflow-wrap:anywhere} [lang=en]{font-size:var(--caption-size,21px);line-height:1.5}
  [lang=zh-CN]{font-size:calc(var(--caption-size,21px) * .8);color:var(--secondary,#5e5d59)}
  .lines{max-height:min(45dvh,12rem);overflow:auto} footer{margin-top:4px}
  button{display:inline-flex;align-items:center;justify-content:center;min-height:44px;min-width:44px;padding:3px 8px;
    border:0;border-radius:8px;background:transparent;color:inherit;font:inherit;cursor:pointer}
  button:enabled:hover,button[aria-pressed=true]{background:var(--panel,#f0eee6)}
  button:disabled{opacity:.48;cursor:default} button:focus-visible,.lines:focus-visible{outline:2px solid var(--action,#985039);outline-offset:-2px}
  [data-drag]{cursor:move;touch-action:none;user-select:none;font-weight:600;padding:6px 8px}
  [data-pip] [data-drag]{cursor:default;touch-action:auto}
  @media(max-height:260px){section{padding:3px 8px}header button,footer button{min-height:32px}.lines{max-height:44dvh}}
`;
const makeButton=(doc,text,label)=>{const b=doc.createElement('button');b.type='button';b.textContent=text;b.setAttribute('aria-label',label||text);b.title=label||text;return b;};
const storageKey='tingye.listening.captions.v1';
const sizes=[17,21,26,32];
export function installListeningCaptions({player,getPrefs}){
  let popup=null,element=null,controls=null,lesson=null,generation=0,drag=null,collapsed=false,initiator=null;
  let showTranslation=null,size=1,last=-1;
  try{
    const prefs=JSON.parse(localStorage.getItem(storageKey))||{};
    if(typeof prefs.showTranslation==='boolean')showTranslation=prefs.showTranslation;
    if(Number.isInteger(prefs.size)&&sizes[prefs.size])size=prefs.size;
  }catch{/* 本轮的字号与译文开关仍可使用。 */}
  function save(){try{localStorage.setItem(storageKey,JSON.stringify({size,showTranslation}));}catch{}}
  function close(){
    generation++;if(!lesson&&!element&&!popup)return;
    const previous=popup;
    const restoreFocus=Boolean(popup||document.activeElement===element);
    popup=null;lesson=null;drag=null;controls=null;last=-1;collapsed=false;
    element?.remove();element=null;
    if(previous&&!previous.closed)previous.close();
    if(restoreFocus&&initiator?.isConnected){
      // 入口位于打开后即收起的播放设置菜单，关闭字幕时焦点应落回可操作的摘要。
      const visible=initiator.closest?.('details:not([open])')?.querySelector('summary')||initiator;
      visible.focus({preventScroll:true});
    }
    initiator=null;
  }
  function place(x,y){
    const width=element.offsetWidth,height=element.offsetHeight;
    element.style.left=Math.max(0,Math.min(x,window.innerWidth-width))+'px';
    element.style.top=Math.max(0,Math.min(y,window.innerHeight-height))+'px';
    element.style.right='auto';element.style.bottom='auto';
  }
  function keepVisible(){
    if(!element||popup||!element.style.left)return;
    const rect=element.getBoundingClientRect();place(rect.left,rect.top);
  }
  function update(force=false){
    if(!controls)return;
    if(player.lesson!==lesson){close();return;}
    const index=player.indexAt(player.position);
    const line=lesson.sentences[index];
    if(!line){close();return;}
    if(force||index!==last){
      if(index!==last)controls.lines.scrollTop=0;
      last=index;
      controls.en.textContent=line.en;
      controls.zh.textContent=line.zh?.trim()||'';
      controls.zh.hidden=!showTranslation||!controls.zh.textContent;
      controls.translation.setAttribute('aria-pressed',String(showTranslation));
      controls.translation.disabled=!controls.zh.textContent;
      controls.prev.disabled=index===0;
      controls.next.disabled=index===lesson.sentences.length-1;
      controls.smaller.disabled=size===0;controls.larger.disabled=size===sizes.length-1;
      element.style.setProperty('--caption-size',sizes[size]+'px');
      keepVisible();
    }
    const nowPlaying=!player.audio.paused||Boolean(player.gapTimer);
    const label=nowPlaying?'暂停':'播放';
    if(controls.toggle.textContent!==label){
      controls.toggle.textContent=label;controls.toggle.setAttribute('aria-label',label);controls.toggle.title=label;
    }
  }
  function applyPalette(){
    if(!popup||!element)return;
    const palette=getComputedStyle(document.documentElement);
    for(const key of ['--text','--surface','--secondary','--hairline','--action','--panel'])element.style.setProperty(key,palette.getPropertyValue(key));
    popup.document.body.style.cssText='margin:0;background:'+palette.getPropertyValue('--surface');
  }
  function mount(doc,inPicture){
    element=doc.createElement('div');element.setAttribute('role','region');element.setAttribute('aria-label','原声字幕');
    element.dataset.listeningCaptions='';
    if(!inPicture)element.dataset.inline='';
    else{
      // 画中画是新的 document，显式带入当前配色以兼容两套网站皮肤和夜间模式。
      applyPalette();
      doc.title='听页 · 原声字幕';doc.documentElement.lang='zh-CN';
    }
    const root=element.attachShadow({mode:'open'}),style=doc.createElement('style');style.textContent=css;
    const section=doc.createElement('section');
    if(inPicture)section.dataset.pip='';
    const header=doc.createElement('header'),title=doc.createElement('strong');title.textContent='原声字幕';title.dataset.drag='';
    const collapse=makeButton(doc,'收起','收起字幕'),exit=makeButton(doc,'关闭','关闭字幕');
    const body=doc.createElement('div'),lines=doc.createElement('div'),en=doc.createElement('p'),zh=doc.createElement('p');
    lines.className='lines';lines.tabIndex=0;lines.setAttribute('role','group');lines.setAttribute('aria-label','当前字幕');
    en.lang='en';zh.lang='zh-CN';lines.append(en,zh);
    const footer=doc.createElement('footer');
    const prev=makeButton(doc,'上一句'),toggle=makeButton(doc,'播放'),next=makeButton(doc,'下一句');
    const translation=makeButton(doc,'译文','显示中文译文'),smaller=makeButton(doc,'缩小','缩小字号'),larger=makeButton(doc,'放大','放大字号');
    controls={prev,toggle,next,translation,smaller,larger,en,zh,lines};
    header.append(title,collapse,exit);footer.append(prev,toggle,next,translation,smaller,larger);body.append(lines,footer);section.append(header,body);
    root.append(style,section);doc.body.append(element);
    const adjacent=delta=>{
      if(player.lesson!==lesson){close();return;}
      player.goLine(Math.min(lesson.sentences.length-1,Math.max(0,player.indexAt(player.position)+delta)),!player.audio.paused||Boolean(player.gapTimer));update(true);
    };
    prev.onclick=()=>adjacent(-1);next.onclick=()=>adjacent(1);
    toggle.onclick=()=>{player.toggle();update();};
    translation.onclick=()=>{showTranslation=!showTranslation;save();update(true);};
    smaller.onclick=()=>{size=Math.max(0,size-1);save();update(true);};
    larger.onclick=()=>{size=Math.min(sizes.length-1,size+1);save();update(true);};
    exit.onclick=close;
    collapse.onclick=()=>{
      collapsed=!collapsed;body.hidden=collapsed;collapse.textContent=collapsed?'展开':'收起';
      collapse.setAttribute('aria-label',collapsed?'展开字幕':'收起字幕');collapse.title=collapse.getAttribute('aria-label');
      collapse.setAttribute('aria-expanded',String(!collapsed));keepVisible();
    };
    collapse.setAttribute('aria-expanded','true');
    if(!inPicture){
      // 只有标题响应拖动，触屏滑过字幕正文仍能正常滚动和选择文字。
      title.addEventListener('pointerdown',e=>{
        if(e.button!==0)return;
        const rect=element.getBoundingClientRect();drag={id:e.pointerId,x:e.clientX-rect.left,y:e.clientY-rect.top};
        title.setPointerCapture(e.pointerId);
      });
      title.addEventListener('pointermove',e=>{if(drag?.id===e.pointerId)place(e.clientX-drag.x,e.clientY-drag.y);});
      title.addEventListener('lostpointercapture',()=>{drag=null;});
    }
    root.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Escape'){e.preventDefault();close();}});
    update(true);exit.focus({preventScroll:true});
  }
  async function open(){
    if(controls&&lesson===player.lesson){if(popup)popup.focus();else element.shadowRoot.querySelector('button').focus();return;}
    close();
    if(!player.lesson?.sentences?.length)return;
    lesson=player.lesson;initiator=document.activeElement===document.body?
      document.querySelector('#playback-settings summary'):document.activeElement;
    if(showTranslation===null)showTranslation=['both','translation'].includes(getPrefs?.()?.mode);
    const current=generation;
    if(window.documentPictureInPicture&&window.matchMedia('(min-width:761px)').matches){
      try{
        // 必须在点击事件本身就请求画中画，等待懒加载会消耗浏览器的用户手势。
        const win=await window.documentPictureInPicture.requestWindow({width:560,height:244});
        if(current!==generation||player.lesson!==lesson){win.close();return;}
        popup=win;win.addEventListener('pagehide',()=>{if(popup===win)close();},{once:true});mount(win.document,true);return;
      }catch{
        // 禁用画中画的浏览器仍可用同一播放器显示网页字幕。
        // 窗口创建后才失败时，也要销毁半初始化的小窗，不能让它与内嵌字幕共用回调。
        if(current===generation&&popup){
          const previous=popup;popup=null;controls=null;element?.remove();element=null;
          if(!previous.closed)previous.close();
        }
      }
    }
    if(current===generation&&player.lesson===lesson)mount(document,false);
  }
  const refresh=()=>update();
  for(const name of ['timeupdate','seeked','seeking','play','pause','ended','emptied','loadedmetadata'])player.audio.addEventListener(name,refresh);
  const onMode=e=>{if(e.detail?.mode!=='reading')close();};
  // 同一页的切卷由宿主立即 close；浏览器后退和离开页面也会清掉画中画。
  document.addEventListener('tingye:listen-mode',onMode);
  document.addEventListener('tingye-theme',applyPalette);
  window.addEventListener('resize',keepVisible);window.addEventListener('pagehide',close);window.addEventListener('hashchange',close);
  return {open,close};
}
