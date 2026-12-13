import assert from 'node:assert/strict';
import test from 'node:test';
import {levelOf,createAudioLevel,bindPracticeVolume,soundKey} from '../public/audio-level.mjs';

class Media extends EventTarget {
  volume=1;
  muted=false;
  emit(){this.dispatchEvent(new Event('volumechange'));}
}

test('新设备、受损偏好与恢复音量在同一规则下处理',()=>{
  assert.deepEqual(levelOf(),{volume:1,muted:false,lastVolume:1});
  for(const value of [0,-1,2,NaN,null,'0',[]])assert.equal(levelOf({volume:value}).muted,true);
  const saved=[],g=createAudioLevel({volume:.24},e=>saved.push(e));
  const m=new Media(),off=g.bind(m);
  g.adjust(0);
  assert.equal(m.volume,0);assert.equal(m.muted,true);
  g.adjust(4);g.adjust('1');g.toggle();
  assert.equal(m.volume,.24);assert.equal(m.muted,false);
  assert.equal(saved.length,2);
  off();g.toggle();assert.equal(m.muted,false);
});

test('其他标签只能令本页更安静，不能放大音量或意外发出声音',()=>{
  const changes=[],g=createAudioLevel({},s=>changes.push(s));
  const m=new Media();
  g.bind(m);g.sync({volume:.23});g.sync({volume:.74});g.sync({volume:0,lastVolume:.23});
  g.sync({volume:1,muted:false});
  assert.equal(m.volume,0);assert.equal(m.muted,true);
  assert.equal(changes.length,0);
  g.toggle();assert.equal(m.volume,.23);assert.equal(m.muted,false);
  g.sync({volume:.8,muted:true});g.sync({volume:.1,muted:false});
  assert.equal(m.muted,true);assert.equal(m.volume,.1);
  assert.equal(changes.length,1);
});

test('浏览器接管物理音量、多个播放器互改与卸载均不会递归写回',()=>{
  const changes=[],g=createAudioLevel({volume:.6},s=>changes.push(s));
  const owned=new Media(),native=new Media(),fixed=new Media();
  Object.defineProperty(fixed,'volume',{get(){return 1;},set(){throw new Error('physical');}});
  g.bind(owned);const off=g.bind(native,true);g.bind(fixed,true);
  owned.emit();native.emit();fixed.emit();
  assert.equal(changes.length,0);
  native.volume=.25;native.emit();native.emit();fixed.emit();
  assert.equal(owned.volume,.25);assert.equal(changes.length,1);
  native.muted=true;native.emit();fixed.emit();
  assert.equal(owned.muted,true);assert.equal(fixed.muted,true);assert.equal(changes.length,2);
  off();native.muted=false;native.emit();assert.equal(owned.muted,true);
});

test('独立整卷读取最新手稿后只写声音字段，损坏的本机记录原样保留',t=>{
  let raw=JSON.stringify({prefs:{muted:true,volume:.16}});
  const storage={getItem:key=>key===soundKey?raw:null,setItem:(key,data)=>{assert.equal(key,soundKey);raw=data;}};
  for(const [k,obj] of Object.entries({window:new EventTarget(),localStorage:storage})){
    const prev=Object.getOwnPropertyDescriptor(globalThis,k);
    Object.defineProperty(globalThis,k,{configurable:true,value:obj});
    t.after(()=>{if(prev)Object.defineProperty(globalThis,k,prev);else delete globalThis[k];});
  }
  const m=new Media(),off=bindPracticeVolume(m);
  assert.equal(m.muted,true);assert.equal(m.volume,.16);
  raw=JSON.stringify({lessons:{new:{drafts:{q1:2}}},prefs:{caption:true,muted:true,volume:.16}});
  m.muted=false;m.emit();
  assert.deepEqual(JSON.parse(raw),{lessons:{new:{drafts:{q1:2}}},prefs:{caption:true,muted:false,volume:.16,lastVolume:.16}});
  window.dispatchEvent(Object.assign(new Event('storage'),{key:soundKey,newValue:'{"prefs":{"muted":true}}'}));
  assert.equal(m.muted,true);
  off();
  for(const bad of ['{','{"prefs":[]}','null','[]']){
    raw=bad;const detach=bindPracticeVolume(m);
    assert.equal(m.muted,true);m.muted=false;m.emit();assert.equal(raw,bad);detach();
  }
});
