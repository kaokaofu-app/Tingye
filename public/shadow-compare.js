import {listenAlone} from './audio-focus.mjs';
import {peakBytes,peakRate,slicePeaks,pitchBytes,pitchRate,slicePitch,pitchContour,pauseCount} from './shadow-wave.js';
import {calculateBarRenderConfig,calculateBarSegments} from './vendor/wavesurfer.mjs';

const unitTime=seconds=>seconds.toFixed(1)+' 秒';
const stopTracks=stream=>stream?.getTracks().forEach(track=>{track.onended=null;track.stop();});

// 两行共用时间刻度，按各自峰值缩放振幅，避免把设备增益差异误判为发音差异。
export function wavePath(samples,ratio=1){
  if(!samples?.length||!Number.isFinite(ratio)||ratio<=0)return '';
  const width=600*Math.min(1,ratio),height=52;
  const config=calculateBarRenderConfig({
    width,height,length:samples.length,pixelRatio:1,options:{barWidth:2,barGap:2,barMinHeight:2}
  });
  let max=1;
  for(const value of samples)max=Math.max(max,value);
  const bars=calculateBarSegments({...config,channelData:[samples],vScale:1/max,canvasHeight:height});
  return bars.map(bar=>'M'+(bar.x+1)+' '+bar.y+'v'+bar.height).join('');
}

const track=(name,label)=>`<div class="sc-track" data-sc="${name}-row">
    <div class="sc-line"><strong>${label}</strong><span data-sc="${name}-duration"></span>
      <button type="button" data-sc="${name}">播放${label}</button></div>
    <div class="sc-graph" data-sc="${name}-graph" hidden>
      <svg viewBox="0 0 600 54" preserveAspectRatio="none" role="img" aria-label="${label}波形">
        <path transform="translate(0 1)" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
      </svg><i hidden></i>
    </div>
    <small data-sc="${name}-hint"></small>
  </div>`;

function message(error){
  if(error?.name==='NotAllowedError')return '未获得麦克风权限。允许本站使用麦克风后可重试。';
  if(error?.name==='NotFoundError')return '找不到麦克风。请接入设备后重试。';
  if(error?.name==='NotReadableError')return '麦克风正忙或不可用。请关闭占用它的应用后重试。';
  return '未能完成录音。请检查麦克风或换用支持录音的浏览器。';
}

// 每次打开都新建独立会话。录音只保存在当前闭包和临时对象 URL 中，绝不写入学习记录。
export function openComparison({host,player,unit,onClose}){
  const original=player.audio,lesson=player.lesson;
  const rate=original.playbackRate,sourceTime=(unit.end-unit.start)/rate;
  const limit=Math.max(8,Math.min(45,Math.ceil(sourceTime*2+2)));
  const dialog=document.createElement('dialog');
  const controller=new AbortController(),signal=controller.signal;
  const listen=(target,name,fn)=>target.addEventListener(name,fn,{signal});
  const replay=new Audio();
  const releaseReplay=listenAlone(replay);
  const supported=window.isSecureContext&&typeof navigator.mediaDevices?.getUserMedia==='function'&&typeof MediaRecorder==='function';
  let closed=false,job=null,take=null,peaks=null,frame=0,sequence=false;
  let reference=null,pitchState='idle';
  dialog.className='ls-compare';
  dialog.setAttribute('aria-labelledby','sc-heading');
  dialog.innerHTML=`<div class="sc-line"><h2 tabindex="-1" id="sc-heading">跟读对比</h2>
      <button type="button" data-sc="close">关闭</button></div>
    <p class="sc-text" lang="en" data-sc="text"></p>
    ${track('original','原声')}${track('take','跟读')}
    <p data-sc="comparison" class="sc-note" hidden></p>
    <section data-sc="pitch" class="sc-pitch" aria-label="语调对比" hidden>
      <div class="sc-line"><strong>语调对比</strong>
        <span class="sc-source">原声</span><span class="sc-voice">跟读</span></div>
      <svg viewBox="0 0 600 80" preserveAspectRatio="none" role="img" aria-label="两段各自相对音高的升降。实线为原声，虚线为跟读。">
        <path d="M0 40H600" stroke="var(--hairline)"/>
        <path data-sc="source-path" vector-effect="non-scaling-stroke"/>
        <path data-sc="voice-path" vector-effect="non-scaling-stroke" stroke-dasharray="5 4"/>
      </svg>
      <small data-sc="pauses"></small>
      <small>按各自发声首尾对齐，空白处音高不稳定。仅看升降，不评分。</small>
    </section>
    <small data-sc="pitch-hint"></small>
    <p data-sc="status" role="status"></p>
    <div class="sc-buttons">
      <button type="button" class="ls-primary" data-sc="record">开始录音</button>
      <span data-sc="timer" hidden></span>
      <button type="button" data-sc="cancel" hidden>取消录音</button>
      <button type="button" data-sc="both" hidden>依次播放</button>
      <button type="button" data-sc="remove" hidden>删除录音</button>
    </div>
    <p class="sc-note sc-privacy" data-sc="privacy"></p>`;
  host.append(dialog);
  const fields=new Map([...dialog.querySelectorAll('[data-sc]')].map(el=>[el.dataset.sc,el]));
  const by=name=>fields.get(name);
  const status=text=>{by('status').textContent=text;};
  by('text').textContent=unit.text;
  by('original-duration').textContent=unitTime(sourceTime)+(rate===1?'':' · '+rate+'×');
  by('original-hint').textContent='正在加载原声波形…';
  by('privacy').textContent=supported?
    '点录音后才使用麦克风，最长 '+limit+' 秒。录音不上传，关闭或切到后台即清除。':
    '此浏览器暂时无法录音。请在支持麦克风录音的浏览器中通过 HTTPS 或本机网址打开。';
  const available=()=>!closed&&!document.hidden&&player.lesson===lesson&&dialog.open;
  function update(){
    const active=job?.stage;
    by('record').disabled=!supported||active==='processing';
    by('record').textContent=active==='asking'?'取消申请':active==='recording'?'停止录音':active==='processing'?'处理中…':take?'重新录音':'开始录音';
    by('record').classList.toggle('recording',active==='recording');
    by('timer').hidden=by('cancel').hidden=active!=='recording';
    by('take-row').hidden=by('comparison').hidden=!take;
    by('both').hidden=by('remove').hidden=!take||Boolean(job);
    by('original').disabled=by('take').disabled=Boolean(job);
    by('original').textContent=original.paused?'播放原声':'停止原声';
    by('take').textContent=replay.paused?'播放跟读':'停止跟读';
    by('both').textContent=sequence?'停止连播':'依次播放';
  }
  function graph(name,bytes,ratio){
    const box=by(name+'-graph');
    box.hidden=!bytes?.length;
    box.querySelector('path').setAttribute('d',wavePath(bytes,ratio));
  }
  function paintPitch(){
    const mine=take?.contour;
    by('pitch').hidden=!reference||!mine;
    by('pitch-hint').textContent=!take||!take.peaks?'':!mine?'跟读的稳定音高较少，可在安静处再试一次。':
      pitchState==='loading'?'正在载入原声语调…':pitchState==='missing'?'暂时没有原声语调数据，可直接回听。':
      pitchState==='ready'&&!reference?'原声中稳定的音高不足，暂不对比语调。':'';
    by('source-path').setAttribute('d',reference&&mine?reference.path:'');
    by('voice-path').setAttribute('d',reference&&mine?mine.path:'');
    const a=pauseCount(peaks,reference,rate),b=pauseCount(take?.peaks,mine);
    by('pauses').textContent=a===null||b===null?'':'句内停顿估计（≥ 0.3 秒） · 原声 '+a+' 次，跟读 '+b+' 次';
  }
  function paint(){
    const span=Math.max(sourceTime,take?.time||0);
    graph('original',peaks,sourceTime/span);
    graph('take',take?.peaks,(take?.time||0)/span);
    paintPitch();
    if(!take)return;
    const delta=take.time-sourceTime;
    by('take-duration').textContent=unitTime(take.time);
    by('take-hint').textContent=take.peaks?'':'此浏览器可回放录音，暂时无法显示跟读波形。';
    by('comparison').textContent=Math.abs(delta)<.1?'两段时长接近':
      '跟读'+(delta>0?'长 ':'短 ')+unitTime(Math.abs(delta))+'（含停顿）';
    if(take.peaks&&peaks)by('comparison').textContent+=' · 时间刻度相同';
  }
  function cursor(){
    frame=0;
    if(closed)return;
    const span=Math.max(sourceTime,take?.time||0);
    for(const name of ['original','take']){
      const source=name==='original',node=by(name+'-graph').querySelector('i');
      node.hidden=source?original.paused:replay.paused;
      if(!node.hidden){
        const t=source?(player.position-unit.start)/rate:replay.currentTime;
        node.style.left=Math.min(100,Math.max(0,t/span*100))+'%';
      }
    }
    if(!original.paused||!replay.paused)frame=requestAnimationFrame(cursor);
  }
  function refresh(){
    if(closed)return;
    update();
    if(!frame)cursor();
  }
  function stopPlayback(){
    sequence=false;
    original.pause();replay.pause();
    refresh();
  }
  function dropTake(){
    if(!take)return;
    replay.pause();
    replay.removeAttribute('src');replay.load();
    URL.revokeObjectURL(take.url);
    take=null;
    by('comparison').textContent=by('take-duration').textContent=by('take-hint').textContent='';
    graph('take',null,0);paintPitch();
  }
  function release(run){
    clearTimeout(run.timeout);clearInterval(run.clock);
    run.release?.();
    if(run.recorder?.state==='recording')try{run.recorder.stop();}catch{/* 设备已被移走。 */}
    stopTracks(run.stream);
    run.stream=null;
  }
  function cancel(text='已取消录音。'){
    const run=job;
    if(!run)return;
    job=null;
    release(run);
    run.parts.length=0;
    status(text);update();
  }
  function close(){
    if(closed)return;
    closed=true;
    controller.abort();
    cancel();
    stopPlayback();
    releaseReplay();dropTake();peaks=reference=null;
    cancelAnimationFrame(frame);
    if(dialog.open)dialog.close();
    dialog.remove();
    onClose();
  }
  async function loadReference(){
    try{
      const response=await fetch('/api/shadow/'+encodeURIComponent(lesson.id),{signal,mode:'same-origin',credentials:'omit',referrerPolicy:'no-referrer'});
      if(!response.ok)throw Error();
      const bytes=new Uint8Array(await response.arrayBuffer());
      if(closed)return;
      if(Math.abs(bytes.length/peakRate-lesson.audio.duration)>.7)throw Error();
      peaks=slicePeaks(bytes,unit.start,unit.end);
      if(!peaks?.length)throw Error();
      by('original-hint').textContent='';
      paint();
    }catch{if(!closed)by('original-hint').textContent='这段原声尚无波形，可直接播放。';}
  }

  // 本机已检出可用音高才请求原声数据。URL 只含既有课程 ID；重录沿用同一句，
  // 即使请求迟到，也只会以当前录音绘图。旧部署缺少该接口时不影响波形和回放。
  async function loadPitch(){
    if(!take?.contour||pitchState!=='idle')return;
    pitchState='loading';
    try{
      const response=await fetch('/api/pitch/'+encodeURIComponent(lesson.id),{signal,mode:'same-origin',credentials:'omit',referrerPolicy:'no-referrer'});
      if(!response.ok)throw Error();
      const bytes=new Uint8Array(await response.arrayBuffer());
      if(closed)return;
      if(Math.abs(bytes.length-lesson.audio.duration*pitchRate)>12)throw Error();
      reference=pitchContour(slicePitch(bytes,unit.start,unit.end));
      pitchState='ready';
    }catch{pitchState='missing';}
    if(!closed)paintPitch();
  }

  async function complete(run){
    if(run!==job)return;
    if(run.stage!=='processing'||!available()){cancel('录音已中断，请重试。');return;}
    const blob=new Blob(run.parts,{type:run.recorder.mimeType||run.parts[0]?.type});
    run.parts.length=0;
    if(!blob.size||run.seconds<.25){cancel('录音过短，请再试一次。');return;}
    let time=run.seconds,bytes=null,contour=null;
    try{
      // 离线解码不接扬声器；少数浏览器无法解码自己录出的格式，仍可用媒体元素回听。
      const decoded=await new OfflineAudioContext(1,1,8000).decodeAudioData(await blob.arrayBuffer());
      if(!available()||run!==job)return;
      if(decoded.duration>0&&Number.isFinite(decoded.duration)){
        time=decoded.duration;
        const mono=decoded.getChannelData(0);
        bytes=peakBytes(mono,decoded.sampleRate);
        contour=pitchContour(pitchBytes(mono,decoded.sampleRate));
      }
    }catch{/* 保留原始录音供回放。 */}
    if(!available()||run!==job)return;
    clearTimeout(run.timeout);
    const url=URL.createObjectURL(blob);
    dropTake();
    take={url,time,peaks:bytes,contour};
    replay.src=url;
    job=null;
    status(bytes&&!bytes.some(Boolean)?'没有检测到声音，请检查麦克风后重录。':'');
    loadPitch();paint();update();
  }
  function finish(run){
    if(job!==run||run.stage!=='recording')return;
    run.stage='processing';
    run.seconds=(performance.now()-run.start)/1000;
    // 先停止采集并释放麦克风，再等异步 dataavailable、stop 和离线解码。
    release(run);
    run.timeout=setTimeout(()=>{if(job===run)cancel('处理录音超时，请重试。');},10000);
    status('正在准备回放…');update();
  }
  async function record(){
    if(!supported||!available()||job)return;
    stopPlayback();
    const run={stage:'asking',parts:[]};
    job=run;
    // 与听页、普通卷和其他标签共用声音互斥。录音占用的是输入设备，不用静音音频占位。
    const input=new EventTarget();
    input.paused=false;
    run.release=listenAlone(input,{pause:()=>{if(job===run)cancel('其他页面开始播放，录音已取消。');}});
    input.dispatchEvent(new Event('play'));
    status('请在浏览器中允许使用麦克风。');update();
    run.timeout=setTimeout(()=>{if(job===run)cancel('等待授权超时，请重试。');},30000);
    try{
      const stream=await navigator.mediaDevices.getUserMedia({audio:true,video:false});
      // 权限框可能比对话框存在得更久；迟到的授权不允许启动录音。
      if(run!==job||!available()){stopTracks(stream);return;}
      run.stream=stream;
      clearTimeout(run.timeout);
      const recorder=run.recorder=new MediaRecorder(stream);
      recorder.ondataavailable=e=>{if(run===job&&e.data.size)run.parts.push(e.data);};
      recorder.onstop=()=>complete(run).catch(()=>{if(run===job)cancel('录音暂时无法回放，请重试。');});
      recorder.onerror=()=>{if(run===job)cancel('录音已中断，请检查麦克风。');};
      for(const track of stream.getTracks())track.onended=()=>{
        if(run===job&&run.stage==='recording')cancel('麦克风连接已中断。');
      };
      recorder.start();
      run.start=performance.now();run.stage='recording';
      const tick=()=>{by('timer').textContent=Math.floor((performance.now()-run.start)/1000)+' / '+limit+' 秒';};
      tick();run.clock=setInterval(tick,250);run.timeout=setTimeout(()=>finish(run),limit*1000);
      status('正在录音，请跟读。');update();
    }catch(error){if(run===job)cancel(message(error));}
  }
  function playOriginal(){
    replay.pause();
    player.seek(unit.start);player.start();refresh();
  }
  function syncVolume(){
    replay.muted=original.muted;
    try{replay.volume=original.volume;}catch{/* 系统接管音量时仍保留网页静音。 */}
  }
  function playTake(){
    if(!take||!available()||job)return;
    original.pause();syncVolume();
    if(replay.currentTime)replay.currentTime=0;
    replay.play().catch(error=>{
      if(closed||error.name==='AbortError')return;
      sequence=false;
      status('回放未能开始，请点“播放跟读”重试。');refresh();
    });
    refresh();
  }
  function ended(){
    original.pause();player.seek(unit.start);
    if(sequence)playTake();
    refresh();
  }
  listen(dialog,'click',event=>{
    const action=event.target.closest('button')?.dataset.sc;
    if(!action)return;
    if(action==='close'){close();return;}
    if(action==='record'&&event.isTrusted){
      if(!job)record();
      else if(job.stage==='asking')cancel();
      else if(job.stage==='recording')finish(job);
      return;
    }
    if(action==='cancel'){cancel();return;}
    if(job)return;
    status('');
    if(action==='remove'){stopPlayback();dropTake();paint();update();by('record').focus();return;}
    if(sequence||action==='original'&&!original.paused||action==='take'&&!replay.paused){stopPlayback();return;}
    if(action==='take')playTake();
    if(action==='original'||action==='both'){sequence=action==='both';playOriginal();}
  });
  listen(dialog,'keydown',event=>event.stopPropagation());
  listen(dialog,'cancel',event=>{event.preventDefault();close();});
  listen(dialog,'close',close);
  listen(document,'visibilitychange',()=>{if(document.hidden)close();});
  listen(document,'freeze',close);
  listen(window,'pagehide',close);
  listen(window,'hashchange',close);
  listen(window,'storage',event=>{if(event.key==='tingye.exam.v1'&&event.newValue)close();});
  listen(original,'volumechange',syncVolume);
  listen(document,'tingye:audio-error',()=>{sequence=false;status('原声暂时无法播放，请重试。');refresh();});
  listen(replay,'error',()=>{if(take&&replay.error){sequence=false;status('浏览器无法回放这段录音。');refresh();}});
  listen(replay,'ended',()=>{sequence=false;refresh();});
  for(const media of [original,replay]){
    listen(media,'play',()=>{if(!media.paused&&job)cancel('播放开始，录音已取消。');refresh();});
    listen(media,'pause',()=>{
      if(original.paused&&replay.paused)sequence=false;
      refresh();
    });
  }
  update();
  dialog.showModal();
  dialog.querySelector('h2').focus({preventScroll:true});
  loadReference();
  return {close,ended};
}
