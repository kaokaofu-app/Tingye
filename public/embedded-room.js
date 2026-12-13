import {studyRoomEnabled} from './study-room.js';

// 即便来自正确的子站也只认公开的工具名和站内路径，不接收跳转网址或可执行标记。
export function roomNavigation(data) {
  if (!Array.isArray(data?.groups) || data.groups.length>24) return;
  const groups=[], seen=new Set();
  for(const group of data.groups){
    if(typeof group?.label!=='string'||!Array.isArray(group.pages)||group.pages.length>50)return;
    const pages=[];
    for(const page of group.pages){
      if(!page || typeof page.label!=='string' || typeof page.href!=='string' || page.href.length>120 ||
          !/^\/[a-z0-9_-]+(?:\/[a-z0-9_-]+)*$/i.test(page.href) || seen.has(page.href))continue;
      seen.add(page.href);
      pages.push({href:page.href,label:page.label.slice(0,60)});
    }
    if(pages.length)groups.push({label:group.label.slice(0,50),pages});
  }
  if(groups.length)return {groups,current:seen.has(data.current)?data.current:'',notes:data.notes===true};
}

// 研习室覆盖练习区，侧栏仍可用。保留原页面实例，返回时题号、选项和滚动位置都在。
if (studyRoomEnabled && typeof document!=='undefined') installRoom();

function installRoom() {
  const origin = 'https://study.kaokaofu.top';
  const main = document.querySelector('main');
  const mast = document.querySelector('.mast, .exam-header');
  let panel, frame, opener, scrollYBefore, watch, timer, ready = false;
  let navigation, help, progress;
  let pending = '', pendingTimer, intentTimer;
  const rendered = new WeakMap();
  const isOpen = () => Boolean(panel && !panel.hidden);
  const requested = () => new URL(location.href).searchParams.get('view') === 'study-room';
  const locked = () => document.body.classList.contains('exam-in-progress');

  function appearance() {
    const {look, theme} = document.documentElement.dataset;
    frame?.contentWindow?.postMessage({type:'tingye:appearance', look, theme}, origin);
  }
  function align() {
    const rect = mast.getBoundingClientRect();
    const rail = rect.width < innerWidth / 2 && rect.height > innerHeight / 2;
    panel.style.left = (rail ? Math.max(0, rect.right) : 0) + 'px';
    panel.style.top = (rail ? 0 : Math.max(0, rect.bottom)) + 'px';
    // 整卷页没有主侧栏，平板也可能使用横向导航，此时复用同一份工具菜单。
    const mobileMenu = document.getElementById('mobile-menu');
    panel.dataset.menuInHeader = String(!rail && !mobileMenu?.getClientRects().length);
  }
  function renderTools() {
    if (!navigation || !isOpen()) return;
    // 路由变化只同步选中状态。菜单结构不变时保留焦点、滚动位置和原生下拉框。
    const signature = JSON.stringify([navigation.notes,navigation.groups]);
    for (const slot of document.querySelectorAll('[data-study-nav-slot]')) {
      if (rendered.get(slot) === signature && slot.firstElementChild) continue;
      const select = document.createElement('select');
      select.setAttribute('aria-label','选择研习工具');
      select.add(new Option('全部研习工具',''));
      const shortcuts = document.createElement('div');
      shortcuts.className = 'room-shortcuts';
      for (const group of navigation.groups) {
        const options = document.createElement('optgroup');
        options.label = group.label;
        for (const {href,label} of group.pages) {
          options.append(new Option(label,href));
          if (['/chat',navigation.notes?'/calendar':'/space/chat-history','/notebooks'].includes(href)) {
            const button = document.createElement('button');
            button.type = 'button';
            button.textContent = label;
            button.dataset.roomPath = href;
            button.onpointerenter = event => {
              if (event.pointerType === 'mouse') {
                clearTimeout(intentTimer);
                intentTimer = setTimeout(() => prepare(href), 65);
              }
            };
            button.onpointerleave = () => clearTimeout(intentTimer);
            button.onfocus = () => { if (button.matches(':focus-visible')) prepare(href); };
            button.onclick = event => navigate(href,event.detail === 0);
            shortcuts.append(button);
          }
        }
        select.append(options);
      }
      select.value = navigation.current || '';
      select.onchange = () => { if (select.value) navigate(select.value); };
      const more = document.createElement('label');
      more.className = 'room-tool-picker';
      more.innerHTML = '<svg aria-hidden="true" width="18" height="18"><use href="/art/controls.svg#bank"></use></svg><span>研习工具</span><span aria-hidden="true">⌄</span>';
      more.append(select);
      slot.replaceChildren(shortcuts,more);
      rendered.set(slot,signature);
    }
    syncSelection();
  }
  const allowed = href => navigation?.groups.some(group=>group.pages.some(page=>page.href===href));
  function prepare(href) {
    if (isOpen() && allowed(href) && href!==navigation.current && !pending)
      frame?.contentWindow?.postMessage({type:'tingye:prepare', href},origin);
  }
  function syncSelection() {
    if (!navigation) return;
    for (const slot of document.querySelectorAll('[data-study-nav-slot]')) {
      const select = slot.querySelector('select');
      if (select) select.value = pending || navigation.current || '';
      for (const button of slot.querySelectorAll('[data-room-path]')) {
        const path = button.dataset.roomPath;
        if (path===navigation.current) button.setAttribute('aria-current','page');
        else button.removeAttribute('aria-current');
        button.toggleAttribute('data-pending',path===pending);
      }
      slot.toggleAttribute('data-routing',Boolean(pending));
    }
  }
  function resetIntent() {
    clearTimeout(intentTimer);
    clearTimeout(pendingTimer);
    pending = '';
  }
  function navigate(href,keyboard=false) {
    if (!allowed(href) || !isOpen()) return;
    document.querySelector('#mobile-navigation[open]')?.close();
    if (href===pending) return;
    resetIntent();
    // 点击当帧给出反馈。aria-current 只在子站确认路由后更新，慢请求不能覆盖后点的目标。
    pending = href;
    syncSelection();
    pendingTimer = setTimeout(() => { resetIntent(); syncSelection(); }, 6000);
    frame?.contentWindow?.postMessage({type:'tingye:navigate', href}, origin);
    // 鼠标每点一次都强制聚焦 iframe 会让日历、工作区和权限模块同时重新请求。
    if (keyboard) frame?.focus({preventScroll:true});
  }
  function load(context) {
    resetIntent();
    ready = false;
    navigation = null;
    document.querySelectorAll('[data-study-nav-slot]').forEach(slot => slot.replaceChildren());
    clearTimeout(timer);
    const retry = panel.querySelector('[data-room-retry]');
    retry.hidden = true;
    progress.hidden = false;
    progress.textContent='正在打开研习室…';
    const next = document.createElement('iframe');
    next.title = '听页 AI 研习室';
    next.referrerPolicy = 'no-referrer';
    next.src = origin + '/chat' + (context ? '#' + new URLSearchParams({context}) : '');
    // 换题时创建新的文档，让研习室按正常入口读取草稿。普通返回则复用已打开的会话。
    if (frame) frame.replaceWith(next);
    else panel.append(next);
    frame = next;
    retry.onclick = () => load(context);
    timer = setTimeout(() => {
      if (ready) return;
      retry.hidden = false;
      progress.textContent = '研习室连接超时，练习进度已保留。';
    }, 12000);
  }
  // 讲题留在听页本身。子工作区不会拿到密钥，也不能经由消息来触发模型调用。
  function tutor() {
    const source=opener;
    if(!isOpen() || locked() || !source?.isConnected || !source.dataset.studyPart)return leave();
    const path=source.dataset.studyTutorHref;
    leave();
    if(!path)return source.dispatchEvent(new Event('tingye:coach'));
    const url=new URL(path,location.href);
    if(url.origin===location.origin && url.pathname==='/' && url.hash.startsWith('#papers/') &&
      ['ai','evidence'].includes(url.searchParams.get('paperAction')))location.assign(url.href);
  }
  function show(context = '', trigger) {
    if (locked()) return;
    if (!panel) {
      panel = document.createElement('section');
      panel.id = 'embedded-room';
      panel.hidden = true;
      panel.setAttribute('aria-label','AI 研习室');
      panel.innerHTML = '<header><button type="button" data-room-back><span aria-hidden="true">‹</span> 返回练习</button><h1>AI 研习室</h1><button type="button" data-room-help hidden></button><div data-study-nav-slot></div></header><div class="room-progress"><span role="status"></span><button type="button" data-room-retry hidden>重新连接</button></div>';
      document.body.append(panel);
      panel.querySelector('[data-room-back]').onclick = leave;
      help=panel.querySelector('[data-room-help]');
      help.onclick=tutor;
      progress=panel.querySelector('[role=status]');
      watch = new ResizeObserver(align);
    }
    if (!isOpen()) {
      opener = trigger;
      help.hidden=!context || !trigger?.dataset?.studyPart;
      help.textContent=trigger?.dataset?.studyTutorHref && trigger.dataset.studyPart==='listening'?'回听本题':'讲解本题';
      scrollYBefore = window.scrollY;
      main.inert = true;
      document.querySelectorAll('audio, video').forEach(media => media.pause());
      document.querySelector('#mobile-navigation[open]')?.close();
      document.body.setAttribute('data-study-open','');
      document.dispatchEvent(new Event('tingye-room-visibility'));
      panel.hidden = false;
      align();
      watch.observe(mast);
      window.addEventListener('resize', align);
      // 直接从书签进入时先播报标题，只有键盘导航才把焦点框放在下一步可操作按钮。
      const heading=panel.querySelector('h1');
      heading.tabIndex=-1;
      const target=document.documentElement.dataset.input==='keyboard'?panel.querySelector('[data-room-back]'):heading;
      target.focus({preventScroll:true});
    }
    if (!frame || context) load(context);
    else { appearance(); renderTools(); }
  }
  function hide() {
    if (!isOpen()) return;
    resetIntent();
    panel.hidden = true;
    document.body.removeAttribute('data-study-open');
    document.dispatchEvent(new Event('tingye-room-visibility'));
    main.inert = false;
    watch.disconnect();
    window.removeEventListener('resize', align);
    window.scrollTo({top:scrollYBefore, behavior:'instant'});
    const target = opener?.isConnected && opener.getClientRects().length ? opener :
      opener?.matches('.study-room-nav') ? [...document.querySelectorAll('#nav .study-room-nav, #mobile-menu')].find(el => el.getClientRects().length) || main : main;
    target.focus({preventScroll:true});
  }
  function leave() {
    const url = new URL(location.href);
    url.searchParams.delete('view');
    // 子工作区也有浏览历史，显式返回始终回到打开它的那道题。
    history.replaceState(history.state,'',url);
    hide();
  }
  function restore() {
    if (!requested()) return hide();
    if (locked()) return leave();
    const url = new URL(location.href);
    const context = new URLSearchParams(url.hash.slice(1)).get('context');
    if (context !== null) {
      url.hash = '';
      history.replaceState(history.state,'',url);
    }
    show(context?.slice(0,4500));
  }
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a[href]');
    if (!link || link.origin !== location.origin || event.defaultPrevented ||
        event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link.pathname !== '/study-room/') {
      if (isOpen() && link.closest('.mast,#mobile-navigation,.exam-header')) leave();
      return;
    }
    event.preventDefault();
    if (locked()) return;
    if (!requested()) {
      const url = new URL(location.href);
      url.searchParams.set('view','study-room');
      history.pushState(history.state,'',url);
    }
    show(new URLSearchParams(link.hash.slice(1)).get('context')?.slice(0,4500), link);
  });
  window.addEventListener('message', event => {
    if (!frame || event.source !== frame.contentWindow || event.origin !== origin) return;
    if (event.data?.type === 'tingye:navigation-ready') {
      frame.contentWindow.postMessage({type:'tingye:shared-navigation'}, origin);
    } else if (event.data?.type === 'tingye:navigation') {
      const next = roomNavigation(event.data);
      if(next){
        navigation=next;
        if (pending===next.current || !allowed(pending)) resetIntent();
        renderTools();
      }
    } else if (event.data?.type === 'tingye:ready') {
      ready = true;
      clearTimeout(timer);
      progress.hidden = true;
      panel.querySelector('[data-room-retry]').hidden = true;
      appearance();
    } else if (event.data?.type === 'tingye:signed-out') {
      // 退出后释放含有私人内容的文档。下一次主动进入才重新申请访客空间。
      clearTimeout(timer);
      frame.remove();
      frame=navigation=null;
      panel.querySelector('[data-room-retry]').onclick=null;
      if(isOpen())leave();
      opener=null;
    } else if (event.data?.type === 'tingye:return' && isOpen()) leave();
  });
  document.addEventListener('tingye:exam-lock',()=>{if(isOpen())leave();});
  document.addEventListener('tingye-theme', appearance);
  document.addEventListener('tingye-nav-rendered', renderTools);
  window.addEventListener('popstate', restore);
  restore();
}
