// 按显示宽度合并真实音量峰值。分段高亮与录音的时间轴使用同一比例。
const observers = new WeakMap();
function draw(canvas, peaks, section) {
  const {width, height} = canvas.getBoundingClientRect();
  if (!width || !height || !peaks?.length) return;
  const scale = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const palette = getComputedStyle(canvas);
  const ink = palette.getPropertyValue('--secondary').trim();
  const accent = palette.getPropertyValue('--action').trim();
  const range = JSON.parse(canvas.dataset.sectionRanges || '[]')[section];
  const bars = Math.max(1, Math.min(peaks.length, Math.floor(width / 4)));
  const step = width / bars;
  for (let i = 0; i < bars; i++) {
    const begin = Math.floor(i * peaks.length / bars);
    const end = Math.floor((i + 1) * peaks.length / bars);
    let peak = 0;
    for (let n = begin; n < end; n++) peak = Math.max(peak, peaks[n]);
    const bar = Math.max(1, Math.min(1, peak) * height * .78);
    const t = (i + .5) / bars;
    const highlighted = range && t >= range[0] && t <= range[1];
    ctx.globalAlpha = range && !highlighted ? .38 : 1;
    ctx.fillStyle = highlighted ? accent : ink;
    ctx.fillRect(i * step, (height - bar) / 2, Math.max(1, step * .59), bar);
  }
}
export function mountScoreArt(canvas,peaks,sectionIndex=-1) {
  if (!canvas) return;
  let state=observers.get(canvas);
  if (!state) {
    state={peaks,section:sectionIndex,frame:0};
    state.refresh=()=>{
      cancelAnimationFrame(state.frame);
      state.frame=requestAnimationFrame(()=>draw(canvas,state.peaks,state.section));
    };
    const observer=new ResizeObserver(()=>{
      if(!canvas.isConnected){observer.disconnect();return;}
      state.refresh();
    });
    observer.observe(canvas);
    observers.set(canvas,state);canvas.dataset.scoreArt='true';
  }
  if(state.section!==sectionIndex && !matchMedia('(prefers-reduced-motion: reduce)').matches)
    canvas.animate([{opacity:.65},{opacity:1}],{duration:215,easing:'ease-out'});
  state.peaks=peaks; state.section=sectionIndex; state.refresh();
}
document.addEventListener('tingye-theme',()=>document.querySelectorAll('canvas[data-score-art]').forEach(c=>observers.get(c)?.refresh()));

