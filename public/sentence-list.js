import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {formatTime} from './player.js';
import {listenAlone} from './audio-focus.mjs';
import {sentenceQueues,queueLines} from './sentence-queue.mjs';

const labels={pins:'收藏',words:'生词',errors:'错题',notes:'笔记'};

// 随身听共用一个播放头，换句不重取整段音频。它和练习播放器互斥，不写入答题或整卷续播位置。
export function createSentenceList({root,audio,active,saved,library,fetchLesson,savePin,toast,jump,browse,errors,issues,papers}){
  const sets=sentenceQueues({saved:saved(),library,errors,issues,papers});
  const first=Object.keys(labels).find(key=>sets[key].length);
  if(!first){
    root.innerHTML=`<div class="sl-empty"><span class="learn-emblem">${icon('wave',24)}</span>
      <h3>留住没听清的那一句</h3><p>精听时打开「精听工具」收藏当前句，电脑上也可以按 S。生词、笔记和待订正听力题的原句会自动出现在这里。</p>
      <button type="button" class="primary">去听力专项</button></div>`;
    root.querySelector('button').onclick=browse;
    return;
  }
  root.innerHTML=`<section class="sl-player" aria-label="原句播放列表">
    <div class="sl-sources" role="group" aria-label="选择原句来源"></div>
    <div class="sl-display">
      <label class="sl-pick"><span class="sl-number"></span><select aria-label="选择条目"></select></label>
      <div class="sl-header"><span class="sl-time"></span><button type="button" class="quiet" data-sl="pin" aria-pressed="false">收藏</button></div>
      <div class="sl-reader"><p lang="en"></p><p class="sl-zh"></p><p class="sl-remark"></p></div>
      <div class="sl-more"><button type="button" class="quiet" data-sl="reveal">盲听</button><button type="button" class="quiet" data-sl="origin">回到原文 ${icon('right',15)}</button></div>
    </div>
    <div class="sl-buttons">
      <button type="button" class="quiet" data-sl="prev">上一条</button>
      <button type="button" class="primary" data-sl="play"></button>
      <button type="button" class="quiet" data-sl="next">下一条</button>
    </div>
    <div class="sl-options">
      <label>播放速度<select data-sl="rate">${[.75,.9,1,1.1,1.25,1.5].map(v=>`<option value="${v}" ${v===1?'selected':''}>${v}×</option>`).join('')}</select></label>
      <label>每句遍数<select data-sl="repeat">${[1,2,3,5].map(v=>`<option value="${v}">${v} 遍</option>`).join('')}</select></label>
      <label>句间留白<select data-sl="gap">${[0,1,2,3,5].map(v=>`<option value="${v}" ${v===1?'selected':''}>${v} 秒</option>`).join('')}</select></label>
    </div>
    <p class="sl-status" role="status"></p>
    <audio preload="none" hidden></audio>
  </section>`;
  const box=root.querySelector('.sl-player'),$=sel=>box.querySelector(sel),control=key=>$('[data-sl="'+key+'"]');
  const media=$('audio'),play=control('play'),picker=$('.sl-pick select'),notice=$('.sl-status');
  const group=new AbortController(),{signal}=group;
  let category=first,items=sets[first],cursor=0,part=0,turn=0,lines=[],source;
  let running=false,blind=false,version=0,frame=0,delay=0,timeout=0,serial=0,completed=false;
  const live=()=>active()&&box.isConnected&&!signal.aborted;
  const playing=()=>live()&&running&&!document.hidden&&!document.body.hasAttribute('data-study-open');
  const line=()=>lines[part]?.line;
  function playLabel(){
    play.innerHTML=icon(running?'pause':'play',16)+(running?'暂停':completed?'重新连听':lines.length?'开始连听':'重试');
  }
  function silence(){
    ++serial;
    media.onended=media.ontimeupdate=media.onplaying=media.onerror=null;
    media.pause();
    clearTimeout(delay);clearTimeout(timeout);cancelAnimationFrame(frame);
  }
  function stop(message=''){
    silence();running=false;
    if(typeof message==='string')notice.textContent=message;
    playLabel();
  }
  const release=listenAlone(media,{pause:()=>stop('已暂停')});
  function playNow(){
    const x=line();
    if(!x||!playing())return stop();
    silence();
    const id=serial;
    media.volume=audio.volume;media.muted=audio.muted;
    if(media.getAttribute('src')!==source.audio.src)media.src=source.audio.src;
    media.playbackRate=Number(control('rate').value);
    const failed=()=>{if(id===serial)stop('未能播放原声，请点按重试或切换条目。');};
    function finish(){
      if(id!==serial)return;
      silence();
      if(!playing())return stop();
      const repeat=turn+1<Number(control('repeat').value);
      if(!repeat&&part+1>=lines.length&&cursor+1>=items.length){
        completed=true;stop('这一组已听完。');return;
      }
      notice.textContent='句间停顿';
      delay=setTimeout(()=>{
        if(!playing())return stop();
        if(repeat){turn++;playNow();}
        else if(part+1<lines.length){part++;turn=0;render();playNow();}
        else load(cursor+1);
      },1000*Number(control('gap').value));
    }
    function tick(){
      if(id!==serial)return;
      if(!playing())return stop();
      if(media.currentTime>=x.end||media.ended)return finish();
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(tick);
    }
    try{
      notice.textContent='正在读取原声…';
      media.currentTime=x.start;
      media.onerror=failed;
      media.onplaying=()=>{
        if(id!==serial)return;
        clearTimeout(timeout);
        notice.textContent='第 '+(turn+1)+' 遍 · '+(cursor+1)+' / '+items.length;
        tick();
      };
      media.ontimeupdate=tick;media.onended=finish;
      timeout=setTimeout(failed,15000);
      media.play().catch(failed);
    }catch{failed();}
  }
  function pinLabel(){
    const pinned=Boolean(line()&&saved().lessons?.[source.id]?.pins?.[line().id]);
    control('pin').setAttribute('aria-pressed',String(pinned));
    control('pin').innerHTML=icon('bookmark',15)+(pinned?'已收藏':'收藏');
  }
  function render(){
    const x=line(),item=items[cursor];
    $('.sl-number').textContent=(cursor+1)+' / '+items.length;
    picker.value=String(cursor);
    control('prev').disabled=!cursor;
    control('next').disabled=cursor>=items.length-1;
    for(const key of ['origin','pin','reveal'])control(key).disabled=!x;
    pinLabel();
    control('reveal').textContent=blind?'显示原文':'盲听';
    $('.sl-time').textContent=x?formatTime(x.start)+(lines.length>1?' · 依据 '+(part+1)+' / '+lines.length:''):'';
    $('.sl-reader p').textContent=!x?'':blind?'先听原声，试着跟读。':x.en;
    $('.sl-reader p').lang=blind?'zh-CN':'en';
    $('.sl-zh').textContent=x&&!blind?x.zh||'':'';
    $('.sl-remark').textContent=x&&!blind?item.note||item.terms?.join(' · ')||'':'';
    $('.sl-reader').scrollTop=0;
    playLabel();
  }
  async function load(index){
    const ticket=++version;
    silence();cursor=index;part=turn=0;lines=[];completed=false;
    play.disabled=true;render();notice.textContent='正在读取原句…';
    const item=items[cursor];
    try{
      const row=await fetchLesson(item.lesson.id);
      if(!live()||ticket!==version)return;
      lines=queueLines(item,row);
      if(!lines.length)throw Error();
      source=row;render();play.disabled=false;
      notice.textContent='将从当前条目连听到本组末尾。';
      if(running)playNow();
    }catch{
      if(live()&&ticket===version){
        play.disabled=false;stop('暂时找不到这句原声，可重试或听下一条。');
      }
    }
  }
  function select(key){
    stop();category=key;items=sets[category];
    const options=$('.sl-sources');
    for(const b of options.children)b.setAttribute('aria-pressed',String(b.dataset.key===category));
    picker.innerHTML=items.map((item,i)=>`<option value="${i}">${esc(item.lesson.title)}${item.number?' · 第 '+esc(item.number)+' 题':' · '+(i+1)}</option>`).join('');
    load(0);
  }
  $('.sl-sources').innerHTML=Object.keys(labels).filter(k=>sets[k].length).map(k=>
    `<button type="button" class="quiet" data-key="${k}">${labels[k]} ${sets[k].length}</button>`).join('');
  $('.sl-sources').onclick=e=>{const b=e.target.closest('button');if(b&&b.dataset.key!==category)select(b.dataset.key);};
  picker.onchange=()=>load(Number(picker.value));
  control('prev').onclick=()=>{if(cursor>0)load(cursor-1);};
  control('next').onclick=()=>{if(cursor<items.length-1)load(cursor+1);};
  control('reveal').onclick=()=>{blind=!blind;render();};
  control('rate').onchange=()=>{media.playbackRate=Number(control('rate').value);};
  control('pin').onclick=()=>{
    if(!live()||!line())return;
    const add=control('pin').getAttribute('aria-pressed')!=='true';
    if(!savePin(source.id,line().id,add))return;
    pinLabel();
    // 播放中不重排，取消后还可以在原处点回来。
    notice.textContent=add?'已收藏。':'已取消收藏，本轮仍可回听。';
  };
  control('origin').onclick=()=>{if(live()&&line()){stop();jump(source,lines[part].index);}};
  play.onclick=()=>{
    if(running)return stop('已暂停，继续时从本句开头重听。');
    running=true;turn=0;playLabel();
    if(completed||!line())load(completed?0:cursor);
    else playNow();
  };
  function leave(){if(document.hidden||document.body.hasAttribute('data-study-open'))stop('已暂停');}
  document.addEventListener('visibilitychange',leave,{signal});
  document.addEventListener('tingye-room-visibility',leave,{signal});
  window.addEventListener('pagehide',()=>stop(),{signal});
  audio.addEventListener('volumechange',()=>{media.volume=audio.volume;media.muted=audio.muted;},{signal});
  audio.addEventListener('play',()=>stop(),{signal});
  select(first);
  return ()=>{group.abort();version++;stop();release();media.removeAttribute('src');media.load();};
}
