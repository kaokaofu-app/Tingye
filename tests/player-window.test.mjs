import test from 'node:test';
import assert from 'node:assert/strict';
import {AudioDesk} from '../public/player.js';

// 不请求录音或扬声器。用同一个模拟时钟驱动原声进度和播放器计时器，主动控制元数据何时就绪。
class Media extends EventTarget {
  paused=true;seeking=false;ended=false;readyState=0;duration=NaN;src='';at=0;stamp=0;rate=1;plays=0;
  hasAttribute(name){return name==='src'&&Boolean(this.src);}
  getAttribute(name){return this.hasAttribute(name)?this.src:null;}
  removeAttribute(name){if(name==='src')this.src='';}
  emit(name){this.dispatchEvent(new Event(name));}
  load(){this.readyState=0;this.duration=NaN;this.currentTime=0;}
  metadata(duration=120){
    this.duration=duration;this.readyState=1;this.stamp=Date.now();this.emit('loadedmetadata');
    if(!this.paused)this.emit('playing');
  }
  get currentTime(){return this.at+(!this.paused&&this.readyState?(Date.now()-this.stamp)*this.rate/1000:0);}
  set currentTime(value){
    this.at=value;this.stamp=Date.now();
    if(this.readyState)setTimeout(()=>this.emit('seeked'),0);
  }
  get playbackRate(){return this.rate;}
  set playbackRate(value){this.currentTime=this.currentTime;this.rate=value;this.emit('ratechange');}
  async play(){
    this.plays++;
    if(this.paused){this.paused=false;this.stamp=Date.now();this.emit('play');}
    if(this.readyState)this.emit('playing');
  }
  pause(){
    if(this.paused)return;
    this.at=this.currentTime;this.paused=true;this.emit('pause');
  }
}
function piece(start=30){
  return {id:'same-track',audio:{duration:120,src:'/test.mp3'},unit:{start,end:start+10},
    sentences:[{start,end:start+2},{start:start+3,end:start+6},{start:start+7,end:start+10}]};
}
function setup(t,lesson=piece()){
  t.mock.timers.enable({apis:['setTimeout','Date'],now:10000});
  const audio=new Media(),errors=[],events=[],times=[];
  const player=new AudioDesk(audio,{
    error:text=>errors.push(text),playing:active=>events.push(active),clock:time=>times.push(time),line(){},
  });
  player.load(lesson,0);
  const advance=ms=>{
    // 分步执行，确保上一句结束后重新安排的计时器也能收到下一段时长。
    for(let i=0;i<ms;i+=10)t.mock.timers.tick(Math.min(10,ms-i));
  };
  return {audio,player,errors,events,times,advance};
}

test('首开未收到元数据时保留当前篇与最后一次定位，切篇后忽略上一条音频事件',t=>{
  const {player,audio,advance}=setup(t);
  assert.equal(player.position,30);
  player.toggle();
  player.scrub(35);advance(200);
  assert.equal(player.position,35);
  player.load(piece(60),65);
  audio.emit('loadedmetadata');
  assert.equal(player.position,65);
  player.toggle();advance(100);audio.metadata();
  assert.equal(audio.currentTime,65);
  assert.equal(player.index,1);
  advance(5200);
  assert.ok(audio.paused);
  assert.equal(player.position,70);
});

test('自由连听受篇尾限制，暂停、倍速、重绘、迟到的 pause 不能让停止定时器失效',t=>{
  const {player,audio,advance,times}=setup(t);
  player.toggle();audio.metadata();advance(1000);
  player.toggle();advance(12000);assert.equal(player.position,31);
  player.toggle();audio.playbackRate=2;advance(100);
  player.tick(false);audio.emit('pause');advance(4500);
  assert.ok(audio.paused);
  assert.equal(player.position,40);
  assert.ok(times.every(v=>v>=30&&v<=40));
  player.toggle();assert.equal(audio.currentTime,30);
  player.scrub(12);assert.equal(player.position,30);
  player.scrub(999);assert.equal(player.position,40);
});

test('A–B 未完成时单句训练仍在篇尾暂停，已完成的区间在本篇循环',t=>{
  const {player,audio,advance}=setup(t);
  let count=0;
  player.training={boundary:()=>NaN,ended:()=>{count++;audio.pause();}};
  player.start();audio.metadata();advance(10400);
  assert.ok(audio.paused);assert.equal(count,1);assert.equal(player.position,40);
  player.training=null;player.seek(32);player.markRange();
  player.seek(33);player.markRange();advance(2300);
  assert.ok(!audio.paused&&player.position>=32&&player.position<33);
  player.scrub(35);assert.equal(player.range,null);
  advance(5100);assert.ok(audio.paused);
});

test('历史区间只显示当前篇，新增不会吞别篇；拒绝越界或过短的标记和题干',t=>{
  const {player,audio}=setup(t);
  const a={start:10,end:12},b={start:30,end:33},c={start:84,end:89};
  assert.deepEqual(player.markers([a,b,c]),[b]);
  assert.deepEqual(player.addMarker([a,b,c],b),[b,a,c]);
  assert.deepEqual(player.addMarker([a,c],{start:39,end:41}),[a,c]);
  for(const r of [a,c,{start:28,end:31},{start:39,end:40.01},{start:31,end:31.15}]){
    player.setRange(r);assert.equal(player.range,null);
  }
  for(const [start,end] of [[29,31],[40,40.05],[39.5,40.01],[30,30],[32,NaN]])assert.equal(player.playClip(start,end),false);
  assert.equal(audio.plays,0);
});

test('点词后停在当前句末，跨句题干精确停止，取消句循环后不能迟到自动续播',t=>{
  const {player,audio,advance}=setup(t);
  player.goLine(1,false);player.seek(34.9);player.start();audio.metadata();advance(1400);
  assert.ok(audio.paused&&player.position<36&&player.position>=35.94);
  assert.equal(player.playClip(31.25,35.5),true);advance(4500);
  assert.ok(audio.paused&&Math.abs(player.position-35.5)<.03);
  player.configureRepeat(3,1);player.setLoop(true);player.goLine(0);advance(2100);
  assert.ok(audio.paused&&player.gapTimer);
  const plays=audio.plays;
  player.load(piece(60),62);advance(9000);
  assert.ok(audio.paused&&!player.gapTimer&&!player.loop&&!player.range&&!player.clip);
  assert.equal(audio.plays,plays);assert.equal(player.position,62);
});

test('整卷未裁剪时保留原声时长，时间轴不被最后一句截断，切回材料后不带旧位置',t=>{
  const lesson=piece();delete lesson.unit;
  const {player,audio,advance}=setup(t,lesson);
  player.toggle();audio.metadata();advance(52000);
  assert.ok(!audio.paused);assert.equal(player.position,52);
  assert.equal(player.lower,0);assert.equal(player.upper,120);
  player.load(piece(),0);assert.equal(player.position,30);assert.ok(audio.paused);
});
