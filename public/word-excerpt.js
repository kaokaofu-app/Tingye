import {locatePhrase,wordRange} from './lexicon.mjs';
import {icon} from './icons.js';
import {listenAlone} from './audio-focus.mjs';

// 在收藏窗内原速回听。只在学生点播放时加载同一场录音，单独的播放头不改变整卷进度或 A–B 标记。
export function excerptControls({form,audio,player,lesson,line,text,wordIndex,enabled}) {
  const host=form.querySelector('[data-excerpt]');
  if(!line||!host||!(line.start>=0&&line.end>line.start))return;
  const source=lesson.audio.src;
  const snippet=wordRange(line,lesson.wordTimings?.[line.id],text,wordIndex);
  const paragraph=document.createElement('p');
  paragraph.lang='en';
  const match=locatePhrase(line.en,text,wordIndex);
  if(match){
    const mark=document.createElement('mark');
    mark.textContent=line.en.slice(match.left,match.right);
    paragraph.append(line.en.slice(0,match.left),mark,line.en.slice(match.right));
  }else paragraph.textContent=line.en;
  const controls=document.createElement('div');
  const notice=document.createElement('small');
  notice.setAttribute('role','status');
  const clips=excerptPlayer({audio,player,enabled});
  function action(label,[from,to]){
    const btn=document.createElement('button');
    btn.type='button';btn.className='quiet';
    btn.setAttribute('aria-pressed','false');
    btn.innerHTML=icon('play',16);
    btn.append(document.createTextNode(label));
    controls.append(btn);
    btn.onclick=()=>clips.play({btn,notice,source,from,to});
  }
  if(snippet)action(text.includes(' ')?'听词组':'听这个词',snippet);
  action('听原句',[line.start,line.end]);
  host.append(paragraph,controls,notice);
  form.querySelector('#word-term').addEventListener('input',event=>{
    if(event.target.value!==text)clips.stop();
    host.hidden=event.target.value!==text;
  });
  return clips.close;
}

// 原词复读与跨卷例句使用相同的暂停、音量和生命周期约束，搜索时不占用播放器。
export function excerptPlayer({audio,player,enabled}){
  let clip,active,release,frame=0,timer=0;
  const group=new AbortController();
  const stop=()=>{
    cancelAnimationFrame(frame);clearTimeout(timer);
    release?.();release=null;
    if(active){
      active.setAttribute('aria-pressed','false');
      active.querySelector('use')?.setAttribute('href','/art/controls.svg#play');
    }
    if(clip){
      clip.onended=clip.ontimeupdate=clip.onplaying=clip.onerror=null;
      clip.pause();clip.removeAttribute('src');clip.load();
    }
    clip=active=null;
  };
  function play({btn,notice,source,from,to}){
    const toggle=active===btn;stop();
    notice.textContent='';
    if(toggle||!enabled()||document.hidden||!Number.isFinite(from)||!Number.isFinite(to)||from<0||to<=from)return;
    player.cancelGap();audio.pause();
    const next=new Audio();
    release=listenAlone(next,{pause:stop});
    clip=next;active=btn;
    btn.setAttribute('aria-pressed','true');
    btn.querySelector('use')?.setAttribute('href','/art/controls.svg#pause');
    const failure=()=>{
      if(clip!==next)return;
      stop();notice.textContent='这段原声暂时无法播放，请重试。';
    };
    const tick=()=>{
      if(clip!==next)return;
      if(!enabled()||document.hidden||next.currentTime>=to||next.ended){stop();return;}
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(tick);
    };
    next.volume=audio.volume;next.muted=audio.muted;
    next.preload='none';next.src=source;
    next.onerror=failure;next.onended=stop;
    // 在获得媒体元数据前设置默认起点，避免先从录音开头出声。
    next.currentTime=from;
    next.ontimeupdate=tick;
    next.onplaying=()=>{if(clip===next){clearTimeout(timer);tick();}};
    timer=setTimeout(failure,15000);
    next.play().catch(failure);
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop();},{signal:group.signal});
  window.addEventListener('pagehide',stop,{signal:group.signal});
  audio.addEventListener('play',stop,{signal:group.signal});
  // 收藏窗内的回听也要立刻响应另一标签发来的静音操作。
  audio.addEventListener('volumechange',()=>{
    if(!clip)return;
    if(audio.muted)clip.muted=true;
    if(audio.volume<clip.volume)clip.volume=audio.volume;
  },{signal:group.signal});
  return {play,stop,close:()=>{group.abort();stop();}};
}
