export function formatTime(seconds) {
  const whole = Math.max(0, Math.floor(Number(seconds) || 0));
  return String(Math.floor(whole / 60)).padStart(2, '0') + ':' + String(whole % 60).padStart(2, '0');
}

export class AudioDesk {
  constructor(audio, callbacks) {
    this.audio = audio;
    this.callbacks = callbacks;
    this.lesson = null;
    this.index = -1;
    this.segment = null;
    this.clip = null;
    this.loop = false;
    this.repeatLimit=Infinity;
    this.repeatGap=0;
    this.remaining=Infinity;
    this.gapTimer=0;
    this.pendingSeek = null;
    this.range = null;
    this.timer = 0;
    this.training = null;
    this.request = 0;
    audio.addEventListener('loadedmetadata', () => {
      // 换篇会先清空媒体元素。此时可能还有上一条音频的事件排在队列里。
      if(!this.lesson||!audio.readyState||audio.getAttribute('src')!==this.lesson.audio.src)return;
      if(this.lesson.unit&&this.upper<=this.lower){
        audio.pause();
        callbacks.error('录音长度不足，暂时无法播放这篇材料。请重新加载录音。');
        return;
      }
      if (this.pendingSeek !== null) {
        const position = this.pendingSeek;
        this.pendingSeek = null;
        audio.currentTime = this.clamp(position);
      }
      this.tick();
    });
    for (const event of ['timeupdate', 'seeked', 'ratechange', 'playing', 'durationchange']) {
      audio.addEventListener(event, () => this.tick());
    }
    audio.addEventListener('play', () => {if(!audio.paused)callbacks.playing(true);});
    audio.addEventListener('pause', () => {
      // 同一任务里连按暂停、播放时，延迟到达的旧 pause 不能取消新一遍的停止计时器。
      if(!audio.paused)return;
      clearTimeout(this.timer);
      callbacks.playing(Boolean(this.gapTimer));
      this.tick(false);
    });
    audio.addEventListener('ended', () => {
      if(this.pendingSeek!==null||audio.ended===false)return;
      if (this.training) { this.training.ended(); return; }
      if (this.range?.end != null) { this.seek(this.range.start); this.start(); return; }
      if(this.gapTimer)return;
      if (this.loop && this.segment !== null && !this.gapTimer) {
        this.finishLine();
      } else {
        this.segment = null;
        callbacks.playing(false);
        this.tick(false);
      }
    });
    audio.addEventListener('error', () => {
      if (audio.error && this.lesson && audio.hasAttribute('src')) callbacks.error('这段录音暂时无法播放，请检查网络后再点播放。');
    });
  }
  get duration() {
    return this.audio.hasAttribute('src') && this.audio.readyState && Number.isFinite(this.audio.duration) && this.audio.duration>0
      ? this.audio.duration : this.lesson?.audio.duration || 0;
  }
  // 切片仍使用原始 MP3 的绝对时间。只收窄可播放与拖动的区间，原句、题干和个人标记无须换算。
  get lower(){return this.lesson?.unit?.start??0;}
  get upper(){return Math.max(this.lower,Math.min(this.lesson?.unit?.end??Infinity,this.duration));}
  clamp(time){return Number.isFinite(time)?Math.max(this.lower,Math.min(time,this.upper)):this.lower;}
  markers(rows,all=false){
    if(!Array.isArray(rows))return [];
    const limit=all?Math.max(this.duration,this.lesson?.audio.duration??0):this.upper;
    return rows.filter(r=>Number.isFinite(r?.start)&&Number.isFinite(r.end)&&r.end>=r.start+.25&&
      r.start>=(all?0:this.lower)&&r.end<=limit).slice(0,20);
  }
  addMarker(rows,mark){
    // 在本篇新增标记时保留同卷其它材料的历史。只有展示时才按区间过滤。
    const valid=this.markers(rows,true);
    if(!this.markers([mark]).length)return valid;
    return [mark,...valid.filter(r=>r.start!==mark.start||r.end!==mark.end)].slice(0,20);
  }
  get position() {
    const time=this.pendingSeek??this.audio.currentTime;
    // 计时器可能因后台节流稍晚触发，进度与草稿不能因此跳到下一篇。
    return this.lesson?.unit?this.clamp(time):time;
  }
  load(lesson, position) {
    this.request++;
    this.clip = null;
    this.training?.close();
    this.cancelGap();
    this.setRange(null);
    clearTimeout(this.timer);
    if (this.audio.hasAttribute('src')) {
      this.audio.pause();
      this.audio.removeAttribute('src');
      this.audio.load();
    }
    this.lesson = lesson;
    this.index = -1;
    this.segment = null;
    this.loop = false;
    this.pendingSeek = this.clamp(position);
    this.tick(false);
  }
  indexAt(time) {
    const rows = this.lesson?.sentences || [];
    const at = time + 0.012;
    // 播放时绝大多数帧仍在上一句；拖动进度条时直接二分查找。
    if (rows[this.index]?.start <= at && !(rows[this.index + 1]?.start <= at)) return this.index;
    let lo = 0, hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (rows[mid].start <= at) lo = mid + 1;
      else hi = mid;
    }
    return Math.max(0, lo - 1);
  }
  seek(time) {
    if(!Number.isFinite(time))return;
    const target = this.clamp(time);
    if (!this.audio.hasAttribute('src') || !this.audio.readyState) {
      this.pendingSeek = target;
    } else {
      this.pendingSeek = null;
      this.audio.currentTime = target;
    }
    this.tick(false);
    this.callbacks.seeked?.();
  }
  scrub(time) {
    if(!Number.isFinite(time)||!this.lesson)return;
    this.clip = null;
    if (this.training) { this.training.scrub(time); return; }
    this.cancelGap();
    if (this.range?.end != null && (time < this.range.start || time >= this.range.end)) this.setRange(null);
    this.segment = null;
    if (this.loop) {
      const line = this.indexAt(time);
      const s = this.lesson.sentences[line];
      this.segment = line;
      time = Math.max(s.start, Math.min(time, s.end - 0.06));
    }
    this.seek(time);
    this.tick();
  }
  async start() {
    const lesson = this.lesson;
    if (!lesson) return;
    const request=++this.request;
    try {
      if (this.audio.getAttribute('src') !== lesson.audio.src || this.audio.error || this.upper<=this.lower) {
        this.pendingSeek = this.position;
        this.audio.defaultPlaybackRate = this.audio.playbackRate;
        this.audio.src = lesson.audio.src;
      }
      // 在用户手势内直接调用 play；元数据未到时先设置默认位置，loadedmetadata 再按真实时长复核。
      if(!this.audio.readyState&&this.pendingSeek>0){
        try{this.audio.currentTime=this.pendingSeek;}catch{/* 旧播放器必须等到 loadedmetadata。 */}
      }
      await this.audio.play();
    }
    catch (error) {
      if (error.name !== 'AbortError' && this.lesson === lesson && this.request===request) this.callbacks.error('录音未能开始播放，请再点一次播放，或重新打开这组题。');
    }
  }
  toggle() {
    if (this.training) { this.training.toggle(); return; }
    if(this.gapTimer){this.cancelGap();this.callbacks.playing(false);return;}
    if (!this.audio.paused) { this.audio.pause(); return; }
    if (this.position >= this.upper - 0.035 || this.position<this.lower-.01) {
      this.segment=null;
      this.seek(this.range?.start??this.lower);
    }
    if (this.loop && this.segment === null){this.segment = this.indexAt(this.position);this.remaining=this.repeatLimit;}
    this.start();
  }
  goLine(index, play = true) {
    const row = this.lesson?.sentences[index];
    if (!row) return;
    if (this.training) { this.training.goLine(index, play); return; }
    this.clip = null;
    this.cancelGap();
    this.setRange(null);
    this.remaining=this.repeatLimit;
    this.segment = index;
    if (!play) this.audio.pause();
    this.seek(row.start);
    if (play) this.start();
  }
  playClip(start,end) {
    // 题干可能跨两句，或和报号共用一句。精确播放给定区间，不吸附到最近一句，也不进入 A–B 循环。
    if (!this.lesson || this.training || !Number.isFinite(start) || !Number.isFinite(end)
      || start<this.lower || start>=this.upper || end<=start || end>this.upper+(this.lesson.unit?0:.2)) return false;
    this.setLoop(false);
    this.clip={start,end:Math.min(end,this.upper)};
    this.seek(start);
    this.start();
    return true;
  }
  setLoop(enabled) {
    this.clip = null;
    this.setRange(null);
    this.cancelGap();
    this.remaining=this.repeatLimit;
    this.loop = enabled;
    this.segment = enabled ? this.indexAt(this.position) : null;
    if (enabled) {
      const row = this.lesson.sentences[this.segment];
      if (this.position < row.start || this.position >= row.end - .03) this.seek(row.start);
    }
    this.tick();
  }
  cancelGap(){
    clearTimeout(this.gapTimer);
    this.gapTimer=0;
  }
  setRange(range) {
    if(range){
      if(!Number.isFinite(range.start)||range.start<this.lower||range.start+.25>this.upper||
        range.end!=null&&!this.markers([range]).length)return false;
      this.cancelGap();
      this.clip=null;this.segment=null;this.loop=false;
    }
    this.range = range;
    this.callbacks.range?.(range);
    return true;
  }
  markRange() {
    if (this.range?.end != null) { this.setRange(null); this.tick(); return; }
    if (!this.range) {
      if(this.position+.25>this.upper)return false;
      this.setLoop(false);
      this.setRange({start:this.position, end:null});
      return;
    }
    if (this.position < this.range.start + .25) return false;
    this.setRange({start:this.range.start, end:this.position});
    this.seek(this.range.start);
    this.start();
  }
  configureRepeat(count,gap){
    this.repeatLimit=[1,3,5].includes(count)?count:Infinity;
    this.repeatGap=[0,1,3].includes(gap)?gap:0;
    this.remaining=this.repeatLimit;
  }
  finishLine(){
    const row=this.lesson?.sentences[this.segment];
    if(!row||this.gapTimer)return;
    if(this.loop&&this.remaining>1){
      this.remaining--;
      this.seek(row.start);
      if(this.repeatGap){
        this.gapTimer=setTimeout(()=>{this.gapTimer=0;this.start();},this.repeatGap*1000);
        this.audio.pause();
      }else if(this.audio.paused)this.start();
      return;
    }
    this.segment=null;
    this.audio.pause();
    this.seek(this.loop?row.start:Math.max(row.start,row.end-.035));
  }
  tick(checkEnd = true) {
    if (!this.lesson) return;
    // 重算排版只需更新显示，不能取消已经安排好的句尾停止计时器。
    if(checkEnd)clearTimeout(this.timer);
    const time = this.position;
    if (checkEnd && !this.audio.paused && !this.audio.seeking && this.pendingSeek === null) {
      // 精听和普通播放共用一个边界定时器；倍速改变、暂停或跳转都会重新计算。
      const row=this.segment!==null?this.lesson.sentences[this.segment]:null;
      const range=this.range?.end!=null?this.range:null;
      const lower=this.clip?.start??range?.start??this.lower;
      if(this.audio.currentTime<lower-.01){this.seek(lower);return;}
      // 自由连听到最后一个题干自动停。单句、训练和 A–B 有各自更窄的边界，优先沿用它们的策略。
      // 标好 A 还没有 B 时，训练会暂时放开句尾；此时仍要受篇尾限制。整卷保留原生 ended。
      const requested=this.training?this.training.boundary():this.clip?.end??range?.end??row?.end;
      const bound=this.lesson.unit?this.upper:Infinity;
      const end=Number.isFinite(requested)?Math.min(bound,requested):bound;
      const tolerance=this.training ? 0 : this.clip ? .012 : row ? .018 : .015;
      if(time>=end-tolerance){
        if(this.training){this.training.ended();return;}
        if(range){this.seek(range.start);return;}
        if(row){this.finishLine();return;}
        this.clip=null;
        this.audio.pause();this.seek(end);
        return;
      }
      if(Number.isFinite(end)){
        this.timer=setTimeout(()=>this.tick(),Math.max(8,(end-time)*1000/this.audio.playbackRate));
      }
    }
    const index = this.indexAt(time);
    if (index !== this.index) {
      this.index = index;
      this.callbacks.line(index);
    }
    this.callbacks.clock(time, this.duration);
  }
}

export function drawWave(canvas, peaks, percent) {
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(rect.width * ratio), h = Math.round(rect.height * ratio);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.clearRect(0, 0, w, h);
  const split = Math.max(0, Math.min(1, percent)) * w;
  const palette = getComputedStyle(canvas);
  const played = palette.getPropertyValue('--accent').trim() || '#9d5b43';
  const remaining = palette.getPropertyValue('--secondary').trim() || '#aca396';
  if (Array.isArray(peaks) && peaks.length) {
    const count = Math.max(2, Math.floor(rect.width / 4.6));
    const stride = w / count;
    for (let i = 0; i < count; i++) {
      const lo = Math.floor(i * peaks.length / count);
      const hi = Math.max(lo + 1, Math.floor((i + 1) * peaks.length / count));
      let strength = 0;
      for (let j = lo; j < hi; j++) strength = Math.max(strength, peaks[j] || 0);
      const bar = Math.max(2 * ratio, Math.min(1, strength) * (h - 3 * ratio));
      ctx.fillStyle = (i * stride <= split) ? played : remaining;
      ctx.fillRect(i * stride, (h - bar) / 2, Math.max(ratio, stride - 1.9 * ratio), bar);
    }
  } else {
    ctx.fillStyle = remaining; ctx.fillRect(0, (h - 3 * ratio) / 2, w, 3 * ratio);
    ctx.fillStyle = played; ctx.fillRect(0, (h - 3 * ratio) / 2, split, 3 * ratio);
  }
  ctx.fillStyle = played; ctx.fillRect(Math.max(0, Math.min(w - 2 * ratio, split)), ratio, 2 * ratio, h - 2 * ratio);
}
