export function sectionsOf(paper) {
  return paper.exam.sections.filter(section => section.startQuestion >= 1 && section.endQuestion <= paper.questions.length && section.endQuestion >= section.startQuestion);
}

export function materialName(material) {
  return '材料 ' + material.number + (material.kind ? ' · ' + material.kind : '');
}

export function materialRange(material) {
  return material.from === material.to ? '第 ' + material.from + ' 题' : '第 ' + material.from + '–' + material.to + ' 题';
}
export function sectionStarts(paper) {
  if (Array.isArray(paper.sectionStarts)) return paper.sectionStarts;
  const sections = sectionsOf(paper);
  const supplied = sections.map(section => [section.startAudio,section.time].find(value => Number.isFinite(value) && value >= 0 && value < paper.audio.duration));
  return sections.map((section, index) => {
    const prefix = String(section.name || '').trim().toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
    const cue = paper.sentences?.find(line => {
      const words = line.en?.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
      return prefix && (words === prefix || words?.startsWith(prefix + ' directions') || words?.endsWith(' '+prefix+' directions'));
    });
    if (Number.isFinite(cue?.start)) return cue.start;
    const suppliedStart = supplied[index];
    if (suppliedStart !== undefined && supplied.indexOf(suppliedStart) === supplied.lastIndexOf(suppliedStart)) return suppliedStart;
    if (section.startQuestion === 1) return 0;
    const previous = paper.questions[section.startQuestion-2]?.promptAudio?.end;
    const next = paper.questions[section.startQuestion-1]?.promptAudio?.start;
    if (!Number.isFinite(previous) || !Number.isFinite(next)) return null;
    const opening = paper.sentences?.find(line => line.start >= previous && line.start < next);
    return Number.isFinite(opening?.start) ? opening.start : null;
  });
}

// 只用已核验的时间来定位，完整模考始终从整卷音轨起点开始。
// 连续的四级原文已有 passage 标签；六级原文用上一题题干的实际结束位置作为下界。
export function materialStart(lesson,i){
  const {questions,sentences}=lesson;
  const q=questions[i];
  if(!q||!sentences?.length)return 0;
  const first=Math.max(1,q.material?.from||i+1);
  const last=Math.min(questions.length,q.material?.to||i+1);
  // 用同一篇的最早依据限定查找范围，避免不同小题跳到材料内不同的段落。
  const ids=new Set(questions.slice(first-1,last).flatMap(item=>item.evidence||[]));
  const firstEvidence=sentences.findIndex(s=>ids.has(s.id));
  const prev=first>1?questions[first-2]?.promptAudio?.end:0;
  if(firstEvidence>=0&&sentences[firstEvidence].kind==='passage'){
    let k=firstEvidence;
    while(k>0&&sentences[k-1].kind==='passage'&&sentences[k-1].start>=(prev??0)-.01)k--;
    return k;
  }
  if(!Number.isFinite(prev))return Math.max(0,firstEvidence);
  const from=sentences.findIndex(s=>s.start>=prev-.01);
  if(from<0||firstEvidence<from)return Math.max(0,firstEvidence);
  const intro=/^(?:conversation|passage|recording|news report)\s+(?:one|two|three|[1-3])\b/i;
  // 少数卷子漏转录 “Passage One”，但保留了完整答题说明。只认整句说明的结尾，
  // 不猜停顿长度，也不把正文恰好含有 “answer sheet” 的句子跳过去。
  const endOfDirections=/^(?:then,?\s+)?mark the corresponding letter on answer sheet (?:1|one) with a single line through the cent(?:er|re)[.!]?$/i;
  let start=from;
  for(let j=from;j<=firstEvidence;j++){
    const s=sentences[j],line=s.en.trim();
    if(intro.test(line))return j;
    if(j<firstEvidence&&endOfDirections.test(line))start=j+1;
    // “News.” 偶尔被分到上一题末尾，与 “Report two.” 之间隔着整段答题停顿。
    if(q.material?.kind==='新闻'&&/^report\s+(?:one|two|three|[1-3])\.?$/i.test(line)&&
      (j===from||/^news\.?$/i.test(sentences[j-1].en.trim())&&s.start-sentences[j-1].end>5))return j;
    // 个别音轨把“Passage”和“Two …”分隔在答题停顿两侧。独立报幕仍留在整卷。
    if(q.material?.kind==='短文'&&/^(?:one|two|three|[1-3])\b/i.test(line)&&
      /^passage\.?$/i.test(sentences[j-1]?.en.trim())&&s.start-sentences[j-1].end>5)return j;
  }
  return start;
}

// 在带完整原文和已核实题干的整卷上计算。原句下标为闭区间，播放时间为 [start,end)。
// 结尾取本篇最后一个问题的末词，不能用下一篇的起点，否则会带入长停顿或下一节说明。
export function materialWindows(lesson){
  const {questions,sentences,audio}=lesson??{};
  if(!Array.isArray(questions)||!questions.length||!Array.isArray(sentences)||!sentences.length||
    !Number.isFinite(audio?.duration)||audio.duration<=0)return [];
  const ids=new Map(), ends=new Map(), windows=[];
  for(const [i,s] of sentences.entries()){
    // 下标有歧义、时间倒序或原文缺失时，不依靠推测的语速补齐。
    const prev=sentences[i-1];
    if(s?.id==null||ids.has(s.id)||typeof s.en!=='string'||!s.en.trim()||
      !Number.isFinite(s.start)||!Number.isFinite(s.end)||s.start<0||s.start>=s.end||
      s.start<prev?.start||s.start<prev?.end-.01||s.end<=prev?.end)return [];
    ids.set(s.id,i);ends.set(s.end,i);
  }
  // 题号和题干偶尔合并在同一句，缩写也可能把题干分成两行。起点必须落在原句内，
  // 末尾不能多收下一个报幕词。仅保留服务端已附人工核听说明的题面措辞例外。
  const letters=text=>text.toLowerCase().replace(/[^a-z0-9]/g,'');
  const validCues=questions.map(q=>{
    const cue=q?.promptAudio;
    if(!Number.isFinite(cue?.start)||cue.start<0||!(cue.end>cue.start)||cue.end>audio.duration||
      !ends.has(cue.end)||typeof q.prompt!=='string')return false;
    const last=ends.get(cue.end);
    let first=last;
    while(first>0&&sentences[first].start>cue.start)first--;
    if(cue.start<sentences[first].start||cue.start>=sentences[first].end)return false;
    const excerpt=sentences.slice(first,last+1).map(s=>s.en).join(' ');
    const spoken=letters(excerpt);
    const target=letters(q.prompt);
    if(!target)return false;
    if(spoken.endsWith(target))return true;
    if(!cue.note)return false;
    const tokens=text=>text.toLowerCase().match(/[a-z0-9]+/g)??[];
    const printed=tokens(q.prompt),heard=tokens(excerpt);
    return printed.length===heard.length&&printed.at(-1)===heard.at(-1)&&
      printed.filter((word,index)=>word!==heard[index]).length===1;
  });
  for(const [i,q] of questions.entries()){
    const {from,to,kind}=q?.material??{};
    if(from!==i+1||!Number.isSafeInteger(to)||to<from||to>questions.length)continue;
    const previous=questions[i-1]?.promptAudio;
    if(i&&!validCues[i-1])continue;
    const group=Array.from(questions.slice(i,to));
    // 同组每题都要指向同一篇；无法确认首尾、次序或证据时，只跳过受影响的组。
    if(!group.every((item,k)=>item?.material?.from===from&&item.material.to===to&&item.material.kind===kind&&
      (item.paperNumber??item.originalNumber??from+k)===from+k&&
      Array.isArray(item.evidence)&&item.evidence.length&&validCues[i+k]&&
      (!k||item.promptAudio.start>=group[k-1].promptAudio.end)))continue;
    const first=materialStart(lesson,i),start=sentences[first]?.start;
    const end=group.at(-1).promptAudio.end,last=ends.get(end);
    const promptStart=q.promptAudio.start;
    if(!Number.isFinite(start)||start<(previous?.end??0)||start>=promptStart||last<first||
      start<sentences[first-1]?.end||end>sentences[last+1]?.start||end>questions[to]?.promptAudio?.start||
      sentences.slice(first,last+1).some(s=>s.kind==='direction'||/^(?:section\s+[abc]\b|directions\b)/i.test(s.en.trim()))||
      /^(?:news|passage)\.?$/i.test(sentences[first].en.trim())||
      /^(?:news|passage)\.?$/i.test(sentences[last].en.trim()))continue;
    if(!group.every(item=>item.evidence.every(id=>{
      const n=ids.get(id);
      return n>=first&&sentences[n].end<=promptStart;
    })))continue;
    windows.push({from,to,start,end,first,last});
  }
  return windows;
}

