// 只恢复已经录在本课音轨里的问题。分词边界与前端逐词高亮一致，不做同音、近义或模糊匹配。
const words = text => (String(text ?? '').toLowerCase().match(/[a-zà-öø-ÿ0-9]+(?:[’'‐‑-][a-zà-öø-ÿ0-9]+)*|[\u3400-\u9fff]/gu) || [])
  .map(word => word.replace(/’/g, "'").replace(/[‐‑]/g, '-'));
const numbers = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five'.split(' ');

function isAnnouncement(tokens, n) {
  const last = tokens.at(-1);
  if (last !== String(n) && last !== numbers[n]) return false;
  // 部分转写把 “Question 8” 写作 “Section 8”，或只保留了数字。仍须题号一致且后文逐词一致。
  return tokens.length === 1 || ['question','number','section'].includes(tokens.at(-2));
}

function cleanClock(line) {
  const {clock, tokens, start, end} = line;
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start &&
    Array.isArray(clock) && clock.length === tokens.length * 2 &&
    clock.every((v,i) => Number.isFinite(v) && v >= 0 && v <= (end-start)*100 + 1 &&
      (!i || (i%2 ? v > clock[i-1] : v >= clock[i-1])));
}

function locatePrompt(lines, positions, prompt, n) {
  const target = words(prompt);
  if (target.length < 3) return null;
  let match;
  for (const [i,k] of positions.get(target[0]) || []) {
    const first = lines[i];
    const to = k + target.length;
    const remainder = to - first.tokens.length;
    const last = remainder > 0 ? lines[i+1] : first;
    if (!last || remainder > last.tokens.length) continue;
    if (!target.every((word,j) => word === (first.tokens[k+j] ?? last.tokens[k+j-first.tokens.length]))) continue;
    if (match) return null; // 原文重复出现完整题干，无法唯一定位时留给人工核对。
    match = {first, last, i, k, to, remainder};
  }
  if (!match) return null;
  const {first, last, i, k, to, remainder} = match;
  const previous = lines[i-1];
  if (k) {
    if (k > 2 || !isAnnouncement(first.tokens.slice(0,k), n)) return null;
  } else if (!previous || !isAnnouncement(previous.tokens,n) ||
             first.start - previous.end > 2 || first.start < previous.end-.01) return null;
  // “U.S.” 等缩写可能在题干中间断句。只允许连续的两句拼接，并限制两句之间的空隙。
  if (first !== last && (last.start - first.end > 1.5 || last.start < first.end-.01)) return null;
  if (!cleanClock(first) || (first !== last && !cleanClock(last))) return null;
  const after = remainder > 0 ? remainder : to;
  const extra = last.tokens.slice(after).join(' ');
  // 若下一段标题首词被并进了题干行，取最后一个题干词的结束时间，不把标题读出来。
  if (extra && extra !== 'passage') return null;
  const start = k ? first.start + first.clock[k*2]/100 : first.start;
  const end = extra ? last.start + last.clock[after*2-1]/100 : last.end;
  return end - start >= .5 && end - start < 20 ? {start, end} : null;
}

// 仅对已单独核听、逐项核对过的版本修正。原始题库保持只读，材料更版时不套用旧的时间或依据。
function applyVerifiedCues(lesson) {
  const {id,questions,sentences,audio,wordTimings} = lesson;
  const line = (name,start,end,en) => sentences.some(s => s.id === name && s.start === start && s.end === end && s.en === en);
  // 此卷 Q1 和 Q4 的旧片段还收进了下一个报幕词 Question、News。整卷保留原句，单题停在问题末尾。
  if (id === 'cet4-2021-12-2-full' && audio.duration === 1416.998 &&
      audio.src?.endsWith('/five4/cet4-2021-12-2.mp3')) {
    const first = questions[0];
    if (first.id === 'q1' && first.paperNumber === 1 && first.prompt === "What was the woman's problem?" &&
        first.promptAudio?.start === 107.14 && first.promptAudio.end === 110.31 &&
        line('s022',107.14,109.39,"What was the woman's problem?") &&
        line('s023',109.39,110.31,'Question.') && line('s024',125.36,125.76,'Two.') &&
        Array.isArray(wordTimings.s022) && wordTimings.s022.join(',') === '0,74,95,119,119,133,133,181,181,225' &&
        Array.isArray(wordTimings.s023) && wordTimings.s023.join(',') === '0,92') {
      first.promptAudio = {...first.promptAudio,end:109.39};
    }
    const q = questions[3];
    if (q.id === 'q4' && q.paperNumber === 4 && q.prompt === 'What did the family do after the bushfires?' &&
        q.promptAudio?.start === 245.72 && q.promptAudio.end === 249.7 &&
        line('s043',245.72,248.98,'What did the family do after the bush fires.') &&
        line('s044',248.98,249.7,'News.') && line('s045',264.59,265.35,'Report three.') &&
        Array.isArray(wordTimings.s043) && wordTimings.s043.join(',') === '0,72,72,86,86,98,98,134,134,180,180,248,248,262,262,282,282,326' &&
        Array.isArray(wordTimings.s044) && wordTimings.s044.join(',') === '0,72') {
      q.promptAudio = {...q.promptAudio,end:248.98};
    }
  }
  // Q11 与下一篇的 passage 原来共用一行。按原词钟拆行，保持每个词的绝对时间和所有已有原句 ID。
  if (id === 'cet6-2022-09-1-full' && audio.duration === 1642.104 &&
      audio.src?.endsWith('/five6/cet6-2022-09-1-full.mp3')) {
    const q = questions[10], ticks = wordTimings.s110;
    const i = sentences.findIndex(s => s.id === 's110');
    if (q.id === 'q11' && !q.promptAudio && q.prompt === 'What makes children particularly vulnerable to TV commercials?' &&
        sentences[i-1]?.id === 's109' && sentences[i+1]?.id === 's111' &&
        line('s109',646.05,647.15,'Question 11.') &&
        line('s110',647.89,652.89,'what makes children particularly vulnerable to tv commercials passage') &&
        line('s111',666.25,672.75,'Two everyone is supposed to cheer for good guys and we should only punish the bad guys.') &&
        Array.isArray(ticks) && ticks.join(',') === '0,32,32,64,64,102,102,174,174,254,254,316,316,348,348,408,408,500' &&
        !sentences.some(s => s.id === 's110-intro') && !Object.hasOwn(wordTimings,'s110-intro')) {
      const row = sentences[i];
      const label = {id:'s110-intro',en:'passage',start:651.97,end:row.end};
      row.en = row.en.slice(0,-(label.en.length+1));
      row.end = label.start;
      sentences.splice(i+1,0,label);
      wordTimings.s110 = ticks.slice(0,-2);
      wordTimings[label.id] = [0,ticks.at(-1)-ticks.at(-2)];
    }
  }
  if (id === 'cet6-2025-06-1-full' && audio.duration === 1570.969 &&
      audio.src?.endsWith('/five6/cet6-2025-06-1-full-oyama.mp3')) {
    const q = questions[22];
    if (q.id !== 'q23' || q.promptAudio || q.answer !== 0 || q.evidence?.join(',') !== 's229,s257' ||
        q.prompt !== 'What did one study find about Bostonians compared with residents of other U.S. cities?' ||
        !line('s229',1346.69,1354.63,'One study found that people here are less willing to volunteer to help strangers than those residents of other US cities.') ||
        !line('s255',1509.44,1510.52,'Question 23.') ||
        !line('s256',1511.28,1516.4,'What did one city find about Bostonians compared with residents of other U.S.') ||
        !line('s257',1516.68,1516.72,'cities?') || !Array.isArray(wordTimings.s257) || wordTimings.s257.join(',') !== '0,4') return;
    // 原声念 one city，题面和正文依据都是 study。末词 cities 不是依据，旧时间仅有 40 ms。
    const last = sentences.find(s => s.id === 's257');
    last.start = 1516.5;
    last.end = 1516.92;
    wordTimings.s257 = [0,42];
    q.evidence = ['s229'];
    q.promptAudio = {start:1511.28,end:1516.92,note:'这份录音的题干读作 one city，题面为 one study。正文中说的是 One study found…'};
  }
  // 相邻句原标记重叠了 30 ms。复听、逐词高亮与下一句使用同一条时间边界。
  if (id === 'cet6-2021-12-1-full' && audio.duration === 1586.945 &&
      audio.src?.endsWith('/five6/cet6-2021-12-1-full.mp3') &&
      line('s27',114.37,115.77,'If it is...') &&
      line('s28',115.74,121.04,"then you can easily send it back to the manufacturer and they'll send you a brand new one for free.") &&
      Array.isArray(wordTimings.s27) && wordTimings.s27.join(',') === '0,72,72,86,86,140') {
    sentences.find(s => s.id === 's27').end = 115.74;
    wordTimings.s27 = [0,72,72,86,86,137];
  }
  if (id === 'cet6-2021-12-2-full' && audio.duration === 1626.604 &&
      audio.src?.endsWith('/five6/cet6-2021-12-2-full.mp3')) {
    const q = questions[3];
    // S28 只报题号。前两句已完整说出税收用途，不需要把下一段提示列为论据。
    if (q.id === 'q4' && q.answer === 0 && q.evidence?.join(',') === 's26,s27,s28' &&
        q.prompt === 'What does the woman say about her suggested tax increase?' &&
        line('s26',167.78,174.8,"But the taxes I suggest aren't that high, less than 3% only, plus the money generated.") &&
        line('s27',175.14,179.5,'would be allocated to environmental protection, which benefits everyone.') &&
        line('s28',180.24,184.36,'Questions 1 to 4 are based on the conversation you have just heard.')) {
      q.evidence = ['s26','s27'];
    }
  }
}

export function restorePromptCues(lesson) {
  const rows = lesson?.questions;
  if (!lesson?.exam?.sections || !lesson.wordTimings || !Array.isArray(lesson.sentences) ||
      !Number.isFinite(lesson.audio?.duration) || !Array.isArray(rows) || rows.length !== 25) return;
  applyVerifiedCues(lesson);
  if (rows.every(q => q.promptAudio)) return;
  const positions = new Map();
  const lines = lesson.sentences.map(({id,en,start,end},i) => {
    const tokens = words(en);
    tokens.forEach((token,k) => {
      if (!positions.has(token)) positions.set(token,[]);
      positions.get(token).push([i,k]);
    });
    return {start,end,tokens,clock:lesson.wordTimings[id]};
  });
  const cues = rows.map((q,i) => q.promptAudio ||
    (Number(q.paperNumber ?? i+1) === i+1 && locatePrompt(lines,positions,q.prompt,i+1)));
  // 一次算齐再核对相邻片段，顺序反常的两边都不启用。人工已有标记不覆盖。
  rows.forEach((q,i) => {
    const cue = cues[i];
    if (q.promptAudio || !cue || cue.end > lesson.audio.duration ||
        cues.some((other,j) => other && (j<i ? other.end>cue.start : j>i && other.start<cue.end))) return;
    q.promptAudio = cue;
  });
}
