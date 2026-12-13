import {escapeHtml as esc} from './html.js';
const post=(body)=>({method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});

export async function accessContext() {
  try {
    const r=await fetch('/api/context',{cache:'no-store'});
    if (r.ok) return await r.json();
  } catch { /* Keep the study workspace usable if the service is starting. */ }
  return {access:'unknown',canPair:false,aiAvailable:false};
}
export function phoneConnection({openModal,isOpen,getCredentials,goSettings}) {
  let busy=false, lastInfo=null, poll;
  const minute=date=>date?new Date(date).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'}):'';
  async function request(path,body) {
    const r=await fetch('/api/pair/'+path,body===undefined?{cache:'no-store'}:post(body));
    const d=await r.json();
    if (!r.ok) throw new Error(d.error || '连接未完成，请再试一次。');
    return d;
  }
  function render(d) {
    lastInfo=d;
    const choices=d.addresses || [];
    const select=choices.length>1 ? `<label class="field">电脑联网的网卡<select id="pair-ip">${choices.map(a=>`<option value="${esc(a.address)}" ${a.address===d.address?'selected':''}>${esc(a.name)} · ${esc(a.address)}</option>`).join('')}</select></label>` : '';
    const byWifi='<p class="dialog-copy">让手机和电脑连入同一局域网。电脑可用网线连接同一台路由器。请用手机浏览器打开，做题进度保存在该手机。</p>';
    const bt=(action,label,cls='outline')=>`<button type="button" data-pair="${action}" class="${cls}">${label}</button>`;
    let content=byWifi;
    if (!d.active) {
      content+=select+(choices.length?'':'<p class="pair-status">电脑当前没有可用的内网地址。接入 Wi-Fi 或有线网络后再试。</p>')+
        `<div class="dialog-actions">${choices.length?bt('start','生成手机连接码','primary'):bt('refresh','重新检测网络')}</div>`;
    } else {
      if (d.url && !d.paired) {
        content+=`<div class="pair-qr" id="pair-qr"></div><p class="dialog-copy">用手机扫码，再点「连接这台手机」。连接码于 ${minute(d.expiresAt)} 失效。</p>`;
      } else if (d.paired) content+=`<p class="pair-status">手机已连接 · 有效至 ${minute(d.sessionExpiresAt)}</p>`;
      else content+='<p class="pair-status">连接码已过期，可以重新生成。</p>';
      const aiText=d.pairedAi?`手机可用 ${esc(d.aiModel)}，本次还可提问 ${d.aiRemaining} 次。`:'手机可以听原声和做题。需要 AI 时，可授权它使用你在电脑上填写的 API Key。';
      content+=`<p class="dialog-copy">${aiText}</p><div class="word-actions">${d.pairedAi?bt('ai-off','撤销手机 AI 授权'):bt('ai-on','授权手机 AI（最多 '+(d.aiLimit||20)+' 次）')}</div><div class="dialog-actions">${d.url && !d.paired?bt('copy','复制连接'):''}${!d.paired?bt('start','换一个码'):''}${bt('stop','关闭手机连接','primary')}</div><details class="option-details"><summary>手机打不开？</summary><p class="dialog-copy">确认电脑仍开着听页，手机使用 Wi-Fi。部分校园网会隔离设备，可以让电脑连手机热点，再在电脑上重新生成连接码。</p></details>`;
    }
    content+='<p id="pair-error" role="status" hidden class="error-line"></p>';
    openModal('pair','手机连接',content);
    const host = document.getElementById('pair-qr');
    if (d.url && host) import('./qr.js').then(({renderQr}) => {
      if (host.isConnected) renderQr(host, d.url);
    }).catch(() => { if (host.isConnected) host.textContent='请使用下面的配对链接'; });
    if (isOpen()) {
      clearTimeout(poll);
      poll=setTimeout(async()=>{
        if(!isOpen() || busy) return;
        try {
          const fresh=await request('info');
          if(isOpen()) render(fresh);
        } catch { /* The user can retry after reconnecting. */ }
      },d.active && !d.paired ? 3500 : 20000);
    }
  }
  function error(e) {
    if (!isOpen()) return;
    const el=document.getElementById('pair-error');
    if (el) { el.hidden=false; el.textContent=e.message; }
  }
  async function open() {
    openModal('pair','手机连接','<p class="dialog-copy">正在读取本机网络…</p><p id="pair-error" role="status" hidden class="error-line"></p>');
    try { const d=await request('info'); if(isOpen()) render(d); } catch(e) { error(e); }
  }
  async function click(action) {
    if (busy || !isOpen()) return;
    busy=true;
    try {
      if (action==='copy') {
        const text=lastInfo?.url;
        if (!text) return;
        try { await navigator.clipboard.writeText(text); const b=document.querySelector('[data-pair="copy"]'); if(b) b.textContent='已复制'; }
        catch { const el=document.getElementById('pair-error'); el.hidden=false; el.className='dialog-copy pair-url'; el.textContent=text; }
        return;
      }
      let d;
      if (action==='start') d=await request('start',{address:document.getElementById('pair-ip')?.value || lastInfo?.address || lastInfo?.addresses?.[0]?.address});
      else if (action==='stop') d=await request('stop',{});
      else if (action==='ai-off') d=await request('ai',{enabled:false});
      else if (action==='ai-on') {
        const cfg=getCredentials();
        if (!cfg.key) { goSettings(); return; }
        d=await request('ai',{enabled:true,...cfg});
      } else d=await request('info');
      if (isOpen()) render(d);
    } catch(e) { error(e); } finally { busy=false; }
  }
  return {open,click};
}
