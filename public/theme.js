// 在样式加载前应用已选外观，刷新时首屏就与上次一致。
// 目录 JSON 可与界面模块同时请求，避免慢网下先等完脚本再额外等待一轮网络。
// 仅在公开真题目录预取一次。听力版、整卷、研习室和直达学习页都不代取资料。
if(document.documentElement.dataset.publicEdition==='cet'&&['','#papers'].includes(location.hash)&&
   !location.search&&!document.querySelector('link[rel="preload"][as="fetch"]')){
  const preload=document.createElement('link');
  preload.rel='preload';
  preload.as='fetch';
  preload.crossOrigin='anonymous';
  preload.href='/api/papers';
  document.head.append(preload);
}
const system=matchMedia('(prefers-color-scheme: dark)');
const themeKey='tingye.theme';
const lookKey='tingye.look';
const looks={workspace:'原生玻璃',warm:'燕麦阅读'};
const names={light:'日间',dark:'夜间',system:'跟随系统'};
function validMode(value){return Object.hasOwn(names,value)?value:'light';}
let mode='light';
let look='workspace';
function savedLook(value){return Object.hasOwn(looks,value)?value:'workspace';}
try{mode=validMode(localStorage.getItem(themeKey));look=savedLook(localStorage.getItem(lookKey));}catch{}
// 从词页带回外观，不扩展登录 Cookie 的域。词头仍留在 # 后，不进入服务端请求。
if(location.hash.startsWith('#atlas/')&&location.search){
  const link=new URL(location.href);
  const params=link.searchParams;
  if(params.get('from')==='atlas'&&Object.hasOwn(looks,params.get('look'))&&Object.hasOwn(names,params.get('appearance'))){
    look=params.get('look');mode=params.get('appearance');
    try{localStorage.setItem(themeKey,mode);localStorage.setItem(lookKey,look);}catch{}
    for(const key of ['from','look','appearance'])params.delete(key);
    history.replaceState(history.state,'',link);
  }
}
// 在解析主界面前确定导航宽度。慢网下也不会先画展开侧栏再把整页推到左侧。
let compact=false;
try{compact=localStorage.getItem('tingye.rail')==='compact';}catch{}
document.documentElement.dataset.rail=compact?'compact':'full';
function paint(){
  const dark=mode==='dark'||(mode==='system'&&system.matches);
  document.documentElement.dataset.look=look;
  document.documentElement.dataset.appearance=mode;
  // 许可页也应用用户选择，但不加载工作台布局或显示外观选择器。
  const skin=document.getElementById('workspace-skin');
  if(skin)skin.media=look==='workspace'?'all':'not all';
  document.documentElement.dataset.theme=dark?'dark':'light';
  document.documentElement.classList.toggle('dark',dark);
  // 手机地址栏与页面使用同一张纸的颜色，包括用户切换系统明暗时。
  document.querySelector('meta[name="theme-color"]').content=getComputedStyle(document.documentElement).getPropertyValue('--nb-paper').trim();
  const picker=document.getElementById('theme-switch');
  if(picker){
    picker.value=mode;
    document.getElementById('appearance-name').textContent=names[mode];
  }
  const stylePicker=document.getElementById('look-switch');
  if(stylePicker)stylePicker.value=look;
  document.dispatchEvent(new Event('tingye-theme'));
}
paint();
// 点击触发的程序化聚焦可能继承键盘焦点样式。以实际输入方式控制装饰边框。
document.addEventListener('pointerdown',()=>{document.documentElement.dataset.input='pointer';},true);
document.addEventListener('keydown',event=>{
  if(!event.ctrlKey && !event.metaKey && !event.altKey) document.documentElement.dataset.input='keyboard';
},true);
system.addEventListener('change',()=>{if(mode==='system')paint();});
window.addEventListener('storage',event=>{
  if(event.key===themeKey||event.key===null){mode=validMode(event.newValue);paint();}
  if(event.key===lookKey||event.key===null){look=savedLook(event.newValue);paint();}
});
document.addEventListener('DOMContentLoaded',()=>{
  // 占位由 HTML 提供。入口脚本下载中断时仍有可用的重试与退出路径。
  const opening=document.getElementById('opening');
  if(opening){
    const link=opening.querySelector('a');
    if(document.getElementById('main'))link.onclick=e=>{e.preventDefault();location.reload();};
    setTimeout(()=>{
      if(!opening.isConnected)return;
      opening.firstChild.textContent='载入时间较长，请检查网络。';
      opening.dataset.slow='true';
    },8500);
  }
  function chooseLook(next){
    look=savedLook(next);
    try{localStorage.setItem(lookKey,look);}catch{}
    paint();
  }
  document.getElementById('look-switch')?.addEventListener('change',e=>chooseLook(e.target.value));
  document.addEventListener('click',e=>{
    if(e.target.closest('[data-toggle-look]'))chooseLook(look==='warm'?'workspace':'warm');
  });
  paint();
  // 宽屏收起后各功能入口仍可用。小屏使用固定导航，手机不继承桌面的收起布局。
  const railButton=document.getElementById('rail-toggle');
  function setRail(compact){
    document.documentElement.dataset.rail=compact?'compact':'full';
    railButton.setAttribute('aria-expanded',String(!compact));
    railButton.title=railButton.ariaLabel=compact?'展开导航':'收起导航';
  }
  if(railButton)setRail(compact);
  railButton?.addEventListener('click',()=>{
    compact=!compact;setRail(compact);
    try{localStorage.setItem('tingye.rail',compact?'compact':'full');}catch{}
  });
  document.getElementById('theme-switch')?.addEventListener('change',event=>{
    mode=validMode(event.target.value);
    try{localStorage.setItem(themeKey,mode);}catch{}
    paint();
  });
  // 列表只在第一次进入视口时显现，翻页和输入不重复触发。
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  const view=document.getElementById('other-view');
  if(!view||!('IntersectionObserver' in window))return;
  const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){entry.target.classList.add('revealed');observer.unobserve(entry.target);}}, {threshold:.04});
  // 只观察列表区，避免播放时为每次时间文本变化扫描 DOM。被筛选移走的行须释放引用。
  function track(nodes,watch){
    const selector='.issue,.lesson-card,.book-row';
    for(const node of nodes){
      if(node.nodeType!==1)continue;
      const act=el=>watch?observer.observe(el):observer.unobserve(el);
      if(node.matches(selector))act(node);
      node.querySelectorAll(selector).forEach(act);
    }
  }
  new MutationObserver(records=>{
    if(reduce.matches){observer.disconnect();return;}
    for(const record of records){
      track(record.removedNodes,false);
      track(record.addedNodes,true);
    }
  }).observe(view,{childList:true,subtree:true});
});
