// 只广播“这次播放开始了”。不传题号、来源、听力进度、作答或身份，也不触碰系统声音。
const name='tingye.audio.focus.v1';
let session;

function connect(){
  let bus=null;
  const id=globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2);
  const now=()=>performance.timeOrigin+performance.now();
  let owner=null,stamp=0,serial='';
  const newer=msg=>msg.at>stamp || (msg.at===stamp && msg.from>serial);
  function yieldAudio(){
    const active=owner;
    owner=null;
    active?.pause();
  }
  function broadcast(message){
    if(bus){
      try{bus.postMessage(message);return;}catch{}
    }
    // 不支持 BroadcastChannel 的旧浏览器同样可以互斥，只保留瞬时通知。
    try{localStorage.setItem(name,JSON.stringify(message));localStorage.removeItem(name);}catch{}
  }
  function received(msg){
    if(!msg||msg.from===id||typeof msg.from!=='string'||!Number.isFinite(msg.at)||!newer(msg))return;
    stamp=msg.at;serial=msg.from;
    if(!owner)return;
    if(owner.exam&&!owner.media.paused&&!msg.exam){
      // 等待另一窗口收到模考状态的短暂间隔，当前考场的录音不可被普通练习打断。
      stamp=now();serial=id;
      broadcast({from:id,at:stamp,exam:true});
    }else yieldAudio();
  }
  function listen(){
    if(bus||!('BroadcastChannel' in window))return;
    try{
      bus=new BroadcastChannel(name);
      bus.onmessage=event=>received(event.data);
    }catch{bus=null;}
  }
  window.addEventListener('storage',event=>{
    if(event.key===name&&event.newValue)try{received(JSON.parse(event.newValue));}catch{}
  });
  window.addEventListener('pagehide',()=>{
    yieldAudio();
    bus?.close();bus=null;
  });
  window.addEventListener('pageshow',listen);
  listen();
  function start(current){
    if(current.media.paused)return;
    if(owner!==current)yieldAudio();
    owner=current;
    stamp=now();serial=id;
    broadcast({from:id,at:stamp,exam:current.exam});
  }
  return {start,release:current=>{if(owner===current)owner=null;}};
}

export function listenAlone(media,{exam=false,pause=()=>media.pause()}={}){
  if(typeof window==='undefined'||typeof window.addEventListener!=='function')return ()=>{};
  const focus=session??=connect();
  const current={media,pause,exam};
  const start=()=>focus.start(current);
  media.addEventListener('play',start);
  return ()=>{
    media.removeEventListener('play',start);
    focus.release(current);
  };
}
