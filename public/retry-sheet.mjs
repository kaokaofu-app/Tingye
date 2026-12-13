import {label, matchesRecording, practiceUrl} from './paper-attempt.js';
import {readingQuestion} from './reading-retry.js';
import {materialName, materialStart} from './exam-sections.mjs';

const paperId = /^cet([46])-(\d{4})-(0[1-9]|1[0-2])-([123])$/;
const demo = 'cet4-2020-12-1';
const validText = value => typeof value === 'string' && value.trim();
const alphabet = 'ABCD';

// 保留印本的套号。模考和整卷里相同的题只排一次，共用一份原声的不同印本仍分别保留。
export function retrySelection(rows) {
  const papers = new Map();
  let skipped = 0, merged = 0, count = 0;
  for (const row of rows) {
    const lesson = row?.l?.parentPaperId || row?.l?.id;
    const id = row?.paper ?? (typeof lesson === 'string' && lesson.endsWith('-full') ? lesson.slice(0,-5) : '');
    const edition = typeof id === 'string' && paperId.exec(id);
    const n = row?.n;
    if (!edition || !Number.isInteger(n) || n < 1 || n > 55 ||
      (n < 26 ? row.part !== 'listening' : row.part !== 'reading' || !row.paper || id === demo)) {
      skipped++;
      continue;
    }
    if (!papers.has(id)) {
      const [,level,year,month,set] = edition;
      papers.set(id, {id, title:label({level:+level,year:+year,month:+month,set:+set}), rows:new Map()});
    }
    const items = papers.get(id).rows;
    if (items.has(n)) {
      merged++;
      if (!row.paper) continue;
    } else count++;
    // 选择器不接收上次作答、姓名、解析或手写笔记。题面只从本站已校验的原卷重新读取。
    items.set(n, {n, lessonQuestion:row.paper ? undefined : row.q?.id});
  }
  const choices = Array.from(papers.values(), p => ({...p, rows:[...p.rows.values()].sort((a,b)=>a.n-b.n)}));
  return {papers:choices, skipped, merged, count};
}

function listenItem(lesson, row, lines) {
  const {n, lessonQuestion} = row;
  const q = lesson?.questions?.[n-1];
  const info = q?.material;
  if (!q || (lessonQuestion != null && q.id !== lessonQuestion) ||
      (q.paperNumber ?? q.originalNumber ?? n) !== n || !validText(q.prompt) ||
      !Number.isInteger(q.answer) || q.answer < 0 || q.answer > 3 ||
      !Array.isArray(q.options) || q.options.length !== 4 || !q.options.every(validText) ||
      !Array.isArray(q.evidence) || !q.evidence.length ||
      !info || !Number.isInteger(info.number) || info.number < 1 ||
      !Number.isInteger(info.from) || !Number.isInteger(info.to) ||
      info.from < 1 || info.from > n || info.to < n || info.to > 25) return null;
  const selected = new Set(q.evidence.map(String));
  const refs = Array.from(selected, id => lines.get(id));
  if (refs.some(s => !s || !Number.isFinite(s.start) || s.start < 0 || !validText(s.en))) return null;
  refs.sort((a,b)=>a.start-b.start);
  return {n, info, type:'listen', prompt:q.prompt, options:q.options.slice(), key:alphabet[q.answer],
    refs:refs.map(s=>({start:s.start,text:s.en}))};
}

// 阅读和在线重练共用同一套案号、空位、段落、选词及答案校验。不能把关键词定位冒充人工解析。
function readItem(paper, n) {
  const item = readingQuestion(paper,n);
  if (!item) return null;
  const {type, stem, letters, q, sections, source} = item;
  const refs = source.indexes.map(i=>source.excerpts[i]);
  if (!refs.length || refs.some(s=>!validText(s?.text))) return null;
  const options = letters.map(k=>q.options[k]);
  const article = type === 'passage' ? source.excerpts.map(s=>s.text) : sections;
  return {n,type,prompt:stem,options,key:q.key,refs,article,name:source.name};
}

const checkedAudio = /^\/(?:private-content|content)\/(?:[\w-]+\/)*[\w.-]+\.mp3$/;

// 某套题无法对应完整材料时停止生成该套，调用方必须说明缺失并让学生重新选择。
export function retryEdition(selection, paper, lesson) {
  const {id,title,rows} = selection;
  if (!paperId.test(id) || !rows?.length || (id !== demo && paper?.id !== id)) return null;
  const listening = rows.some(row=>row.n<26);
  let lines;
  if (listening) {
    if (!checkedAudio.test(lesson?.audio?.src) || !Array.isArray(lesson?.sentences) ||
        (id === demo ? lesson.id !== demo+'-full' : !matchesRecording(paper,lesson))) return null;
    lines = new Map(lesson.sentences.map(s=>[String(s.id),s]));
    if (lines.size !== lesson.sentences.length) return null;
  }
  const groups = new Map();
  for (const row of rows) {
    const n = row.n;
    const item = n < 26 ? listenItem(lesson,row,lines) : readItem(paper,n);
    if (!item) return null;
    const {type,info,article,name,...question} = item;
    const group = info ? info.from : n < 36 ? 26 : n < 46 ? 36 : n < 51 ? 46 : 51;
    if (!groups.has(group)) {
      if (info) {
        const start = lesson.sentences[materialStart(lesson,n-1)]?.start;
        if (!Number.isFinite(start) || start < 0 || start > question.refs[0].start) return null;
        groups.set(group,{type,name:materialName(info),info,start,questions:[]});
      } else {
        groups.set(group,{type,name,article,questions:[]});
      }
    }
    const part = groups.get(group);
    if (type !== part.type || (info && (part.info.number !== info.number || part.info.to !== info.to))) return null;
    if (type === 'blank' && part.questions.length &&
      question.options.some((o,i)=>o!==part.questions[0].options[i])) return null;
    // 同一题型既控制题组排版又决定题面能否出现题干。单题也要保留类型，避免听力退化成阅读。
    part.questions.push({...question,type});
  }
  return {id,title,groups:[...groups.values()], audio:listening ? lesson.audio.src : '',
    href:id === demo ? '' : practiceUrl(id,'q'+rows[0].n)};
}

// 缓存只活到本次排版结束。每次最多并行处理三套，跨套共享录音时复用同一个请求。
export async function loadRetrySheets(selections, {signal, fetcher=fetch, progress} = {}) {
  const results = Array(selections.length), recordings = new Map();
  let index = 0, completed = 0;
  async function read(url) {
    const request = new AbortController();
    const abort = ()=>request.abort();
    if (signal?.aborted) throw new Error('已取消');
    signal?.addEventListener('abort',abort,{once:true});
    const timer = setTimeout(abort,15000);
    try {
      const response = await fetcher(url,{signal:request.signal,mode:'same-origin'});
      if (!response.ok) throw new Error('题库无法读取');
      return await response.json();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort',abort);
    }
  }
  async function worker() {
    while (index < selections.length && !signal?.aborted) {
      const i = index++, selection = selections[i], {id,rows} = selection;
      try {
        if (!paperId.test(id)) throw new Error('试卷编号无效');
        const paper = id === demo ? null : await read('/api/papers/'+id);
        let lesson;
        if (rows.some(row=>row.n < 26)) {
          const source = id === demo ? id : paper?.listening?.materialPaper;
          if (!paperId.test(source)) throw new Error('原声卷号无效');
          if (!recordings.has(source)) recordings.set(source,read('/api/library/'+source+'-full'));
          lesson = await recordings.get(source);
        }
        results[i] = retryEdition(selection,paper,lesson);
      } catch {
        results[i] = null;
      }
      if (!signal?.aborted) progress?.(++completed,selections.length);
    }
  }
  await Promise.all(Array.from({length:Math.min(3,selections.length)},worker));
  if (signal?.aborted) return null;
  const missing = selections.filter((_,i)=>!results[i]);
  return {sheets:results.filter(Boolean), missing};
}

