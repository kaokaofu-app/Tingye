(() => {
  // 配对前只能读取连接页面；用相同的本机偏好，扫码时不会突然切到夜间。
  const system=matchMedia('(prefers-color-scheme: dark)');
  const modePicker=document.getElementById('pair-mode'),lookPicker=document.getElementById('pair-look');
  function applyAppearance(){
    let choice=modePicker.value,look=lookPicker.value;
    try{choice=localStorage.getItem('tingye.theme')||choice;look=localStorage.getItem('tingye.look')||look;}catch{}
    modePicker.value=['light','dark','system'].includes(choice)?choice:'light';
    lookPicker.value=look==='warm'?'warm':'workspace';
    const dark=choice==='dark'||(choice==='system'&&system.matches);
    document.documentElement.dataset.theme=dark?'dark':'light';
    document.documentElement.dataset.look=lookPicker.value;
    document.querySelector('meta[name="theme-color"]').content=getComputedStyle(document.documentElement).getPropertyValue('--page').trim();
  }
  for(const [el,key] of [[lookPicker,'tingye.look'],[modePicker,'tingye.theme']]){
    el.addEventListener('change',()=>{try{localStorage.setItem(key,el.value);}catch{} applyAppearance();});
  }
  applyAppearance();
  system.addEventListener('change',applyAppearance);
  window.addEventListener('storage',event=>{if(['tingye.theme','tingye.look',null].includes(event.key))applyAppearance();});
  const connect = document.getElementById('connect');
  const message = document.getElementById('message');
  const token = location.hash.slice(1);
  if (location.hash) history.replaceState(null, '', '/pair');
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) {
    message.textContent = '请在电脑的「手机连接」中生成链接，并用这台手机扫描二维码或打开完整链接。';
    return;
  }
  connect.hidden = false;
  connect.addEventListener('click', async () => {
    connect.disabled = true;
    message.textContent = '正在与电脑连接…';
    try {
      const response = await fetch('/api/pair/claim', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type':'application/json' }, body: JSON.stringify({ token })
      });
      const data = await response.json();
      if (!response.ok || !data.paired) {
        message.textContent = data.error || '连接失败，请在电脑上重新获取链接。';
        return;
      }
      location.replace('/');
    } catch {
      message.textContent = '连不上电脑。请确认电脑上的听页仍在运行、手机与电脑连接同一局域网，然后重试。';
      connect.disabled = false;
    }
  });
})();
