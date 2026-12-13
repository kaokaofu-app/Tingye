// 与离线原声对齐器共用分词边界。保留原文的标点和空格，读屏仍能读出完整句子。
const words = /[A-Za-zÀ-ÖØ-öø-ÿ0-9]+(?:[’'‐‑-][A-Za-zÀ-ÖØ-öø-ÿ0-9]+)*|[\u3400-\u9fff]/gu;

// 播放、取词和高亮共用同一分词边界；标点和空白按原样输出。
export function transcriptWords(text, escape) {
  let offset=0,index=0;
  const parts=[];
  for(const match of String(text).matchAll(words)){
    parts.push(escape(text.slice(offset,match.index)),`<span data-word-index="${index}">${escape(match[0])}</span>`);
    offset=match.index+match[0].length;
    index++;
  }
  return parts.join('')+escape(text.slice(offset));
}

function validClock(clock) {
  return Array.isArray(clock) && clock.length > 0 && clock.length % 2 === 0 &&
    clock.every((v,i)=>Number.isFinite(v) && v>=0 && (i%2 ? v>=clock[i-1] : i===0 || v>=clock[i-2]));
}

export function wordStart(lesson,line,token) {
  const s=lesson.sentences[line], clock=lesson.wordTimings?.[s.id];
  if (!validClock(clock) || clock.length/2!==token.parentElement.childElementCount) return s.start;
  const offset=clock[Number(token.dataset.wordIndex)*2]/100;
  return Number.isFinite(offset) && s.start+offset<s.end ? s.start+offset : s.start;
}

function splitLine(element, count) {
  // 原文里的词节点也是点击和键盘目标。换题时复用它们，避免打断正在圈选的词组。
  if(element.firstElementChild?.hasAttribute('data-word-index')) {
    return element.childElementCount===count ? Array.from(element.children) : [];
  }
  const text = element.textContent;
  const matches = [...text.matchAll(words)];
  if (matches.length !== count) return [];
  const fragment = document.createDocumentFragment(), spans = [];
  let offset = 0;
  for (const match of matches) {
    fragment.append(text.slice(offset, match.index));
    const span = document.createElement('span');
    span.textContent = match[0];
    fragment.append(span);
    spans.push(span);
    offset = match.index + match[0].length;
  }
  fragment.append(text.slice(offset));
  element.replaceChildren(fragment);
  return spans;
}

function startedCount(pairs, time) {
  let lo = 0, hi = pairs.length / 2;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (pairs[mid * 2] <= time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export function followWords(audio, player, getTargets) {
  let frame = 0, line = -1, groups = [], clock = [], read = 0, current = -1;
  let timedElements = [];
  function reset() {
    for (const el of timedElements) el.classList.remove('has-word-clock');
    timedElements = [];
    for (const spans of groups) {
      for (const span of spans) span.classList.remove('word-read', 'word-now');
    }
    groups = []; clock = []; read = 0; current = -1; line = -1;
  }
  function update() {
    if (!player.lesson) { reset(); return; }
    const time = player.position, index = player.indexAt(time);
    const s = player.lesson.sentences[index];
    if (!s) { reset(); return; }
    if (index !== line) {
      reset();
      line = index;
      clock = player.lesson.wordTimings?.[s.id] || [];
      // 只有原声时间和英文分词逐项对应时才点亮单词；旧题及缺数据的句子沿用整句指示。
      if (validClock(clock)) {
        for (const el of getTargets(index)) {
          const spans = splitLine(el, clock.length / 2);
          if (!spans.length) continue;
          el.classList.add('has-word-clock');
          timedElements.push(el);
          groups.push(spans);
        }
      }
    }
    if (!clock.length || !groups.length) return;
    const offset = (time - s.start) * 100;
    const count = startedCount(clock, offset);
    const now = count && offset < clock[count * 2 - 1] ? count - 1 : -1;
    if (count === read && now === current) return;
    for (const spans of groups) {
      if (!spans.length) continue;
      for (let i = Math.min(count, read); i < Math.max(count, read); i++) {
        spans[i].classList.toggle('word-read', i < count);
      }
      if (current >= 0) spans[current].classList.remove('word-now');
      if (now >= 0) spans[now].classList.add('word-now');
    }
    read = count; current = now;
  }
  function animate() {
    frame = 0;
    update();
    if (!audio.paused && !audio.ended && !document.hidden) frame = requestAnimationFrame(animate);
  }
  function sync() {
    cancelAnimationFrame(frame);
    animate();
  }
  for (const name of ['playing','pause','seeked','ratechange','ended']) audio.addEventListener(name,sync);
  document.addEventListener('visibilitychange',sync);
  return {update, refresh() { reset(); update(); }};
}
