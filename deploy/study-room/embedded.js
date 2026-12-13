// 只接受来自听页父窗口的外观信息。访客身份与题目内容继续由研习室自己处理。
(() => {
  if (window === window.parent) return;
  const host = 'https://listen.kaokaofu.top';
  const root = document.documentElement;
  let appearance;
  function paint() {
    root.dataset.look = appearance.look;
    root.dataset.theme = appearance.theme;
    root.classList.toggle('dark', appearance.theme === 'dark');
    root.classList.toggle('theme-snow', appearance.look === 'workspace' && appearance.theme === 'light');
    root.classList.toggle('theme-glass', appearance.look === 'warm' && appearance.theme === 'dark');
  }
  const observer = new MutationObserver(paint);
  window.addEventListener('message', event => {
    const data = event.data;
    if (event.origin !== host || event.source !== parent || data?.type !== 'tingye:appearance' ||
        !['warm', 'workspace'].includes(data.look) || !['dark', 'light'].includes(data.theme)) return;
    appearance = data;
    root.dataset.tingyeEmbedded = 'true';
    paint();
    // 上游切换功能页时可能重新应用独立主题，嵌入期间以主站为准。
    observer.observe(root, {attributes:true, attributeFilter:['class']});
  });
  document.addEventListener('click', event => {
    const link = event.target.closest?.('a');
    if (appearance && link?.origin === host && link.pathname === '/') {
      event.preventDefault();
      parent.postMessage({type:'tingye:return'}, host);
    }
  });
  parent.postMessage({type:'tingye:ready'}, host);
})();
