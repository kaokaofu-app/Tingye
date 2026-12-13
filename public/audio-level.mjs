// 用户在图书馆点过静音后，换课程、打开模考或重新进入整卷都要沿用这一选择。
// 此模块只处理网页播放器，不读取也不改变电脑、手机或浏览器的系统音量。
import {listenAlone} from './audio-focus.mjs';
export const soundKey='tingye.study.v1';
const valid=n=>typeof n==='number'&&Number.isFinite(n)&&n>=0&&n<=1;
export function levelOf(prefs) {
  // 新设备按播放器默认值启动，已有音量字段但值已损坏的设备先静音，避免突然满音量。
  const volume=valid(prefs?.volume)?prefs.volume:prefs&&Object.hasOwn(prefs,'volume')?0:1;
  const lastVolume=valid(prefs?.lastVolume)&&prefs.lastVolume>0?prefs.lastVolume:volume||.5;
  return {volume,muted:volume===0||prefs?.muted===true,lastVolume};
}

function apply(media,level){
  if(level.muted)media.muted=true;
  // iOS 等平台可能把音量交给物理按键，即使不能设置音量也要保留静音控制。
  try{if(media.volume!==level.volume)media.volume=level.volume;}catch{}
  if(!level.muted)media.muted=false;
}

export function createAudioLevel(prefs,save=()=>{}){
  let state=levelOf(prefs);
  const listeners=new Set();
  function subscribe(callback){
    listeners.add(callback);callback(state);
    return ()=>listeners.delete(callback);
  }
  function update(next,persist=true) {
    if(next.muted===state.muted&&next.volume===state.volume&&next.lastVolume===state.lastVolume)return;
    state=next;
    for(const listener of listeners)listener(state);
    if(persist)save({...state});
  }
  function adjust(value){
    if(!valid(value))return;
    update({volume:value,muted:value===0,lastVolume:value||state.volume||state.lastVolume});
  }
  function toggle(){
    const volume=state.volume||state.lastVolume;
    update({volume,muted:!state.muted,lastVolume:volume});
  }
  function sync(other){
    const prefs=levelOf(other);
    // 其他标签可立即把此页调低或静音，但任何增大音量、解除静音必须在本页明确操作。
    const volume=Math.min(prefs.volume,state.volume);
    const lastVolume=volume||Math.min(state.lastVolume,prefs.lastVolume);
    update({volume,lastVolume,muted:prefs.muted||state.muted},false);
  }
  function bind(media,editable=false,focus={}){
    const release=listenAlone(media,focus);
    let expected;
    const off=subscribe(level=>{
      apply(media,level);
      expected={volume:media.volume,muted:media.muted};
    });
    const changed=()=>{
      if(!editable || media.volume===expected.volume && media.muted===expected.muted)return;
      update(levelOf({volume:media.volume,muted:media.muted,lastVolume:media.volume||state.volume||state.lastVolume}));
    };
    if(editable)media.addEventListener('volumechange',changed);
    return ()=>{
      off();release();
      if(editable)media.removeEventListener('volumechange',changed);
    };
  }
  return {get level(){return state;},bind,subscribe,adjust,toggle,sync};
}

// 独立 React 整卷页只更新这三个偏好。每次先读最新记录，绝不覆盖别的页刚写的答案和笔记。
export function bindPracticeVolume(media){
  const from=raw=>{
    const data=JSON.parse(raw??'{}');
    if(!data||typeof data!=='object'||Array.isArray(data))throw Error('记录格式异常');
    if(data.prefs!=null&&(typeof data.prefs!=='object'||Array.isArray(data.prefs)))throw Error('偏好格式异常');
    return data;
  };
  const read=()=>from(localStorage.getItem(soundKey));
  let prefs;
  try{prefs=read().prefs;}catch{ /* 当前偏好读不到时允许用户手动设置。 */ prefs={muted:true}; }
  const channel=createAudioLevel(prefs,values=>{
    try{
      const latest=read();
      latest.prefs={...latest.prefs,...values};
      localStorage.setItem(soundKey,JSON.stringify(latest));
    }catch{ /* 禁用存储或旧记录损坏时不覆盖历史，仅在播放器本次使用。 */ }
  });
  const off=channel.bind(media,true);
  const sync=e=>{
    if(e.key===soundKey&&e.newValue)try{channel.sync(from(e.newValue).prefs);}catch{}
  };
  window.addEventListener('storage',sync);
  return ()=>{off();window.removeEventListener('storage',sync);};
}
