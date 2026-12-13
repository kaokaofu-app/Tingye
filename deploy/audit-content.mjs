/**
 * 离线核验题库。默认检查源码树，也可以用 --root 指向已解包的发布候选目录。
 * 只读本地文件，不连接网络或调用模型，不改写题面、录音与答案。
 * node deploy/audit-content.mjs --report <新建的.json> [--root <目录>] [--decode | --no-audio] [--strict]
 * 默认用 ffprobe 核对音轨，时长异常则用 ffmpeg 静默解码。--decode 全量解码。--strict 将待人工复核项也作为非零退出。
 */
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, existsSync} from 'node:fs';
import {open, readFile, readdir, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as equal, parseArgs, promisify} from 'node:util';
import {createCatalog, existingFileUnder} from '../service/library.mjs';
import {paperResource} from '../service/papers.mjs';
import {reviewEvidence} from '../service/listening-review.mjs';
import {materialStart,materialWindows,sectionStarts} from '../public/exam-sections.mjs';
import {readingQuestion} from '../public/reading-retry.js';
import {transcriptWords} from '../public/word-follow.js';
import {writingGuide} from '../public/writing-guide.mjs';

const rootHere = fileURLToPath(new URL('../', import.meta.url));
const execute = promisify(execFile);
const letters = 'ABCD';
const startOf = {4:[1,3,5,8,12,16,19,22], 6:[1,5,9,12,16,19,22]};
const sectionOf = {4:[1,8,16], 6:[1,9,16]};
const numericRange = (start, count) => Array.from({length:count}, (_,i) => start+i);
const filled = s => typeof s === 'string' && s.trim().length > 0;
const digits = obj => Object.keys(obj || {}).map(Number).sort((a,b) => a-b);
const readJson = async file => JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/,''));
const residual = /\b(?:questions?\s+\d+\s*(?:to|and|[-–—])\s*\d+|section\s+[ABC]\s+directions\b|directions\s*:\s*in this section)\b/i;
const range = /\bquestions?\s+(\d+)\s*(?:to|and|[-–—])\s*(\d+)\s+are\s+based\s+on\b/i;
const run = async (args, options = {}) => execute('ffprobe', args, {windowsHide:true, timeout:12000, ...options});

async function audioInfo(file) {
  // 不播放、不解码输出，且限制为本地 file 协议。
  const {stdout} = await run(['-v','error','-protocol_whitelist','file','-show_entries',
    'format=duration:stream=codec_type,codec_name','-of','json',file]);
  const {format,streams} = JSON.parse(stdout);
  const track = streams?.find(stream => stream.codec_type === 'audio');
  const seconds = Number(format?.duration);
  if (!track || !Number.isFinite(seconds) || seconds <= 0) throw new Error('无法读取有效音轨');
  return {seconds, codec:track.codec_name};
}

async function decodedDuration(file) {
  // 部分 MP3 的容器时长由文件大小估算，误差会超过 4 秒。按实际解码样本重建时间戳并丢弃输出。
  const {stdout} = await execute('ffmpeg', ['-nostdin','-v','error','-xerror','-threads','1',
    '-protocol_whitelist','file','-i',file,'-map','0:a:0','-af','asetpts=N/SR/TB',
    '-nostats','-progress','pipe:1','-f','null','-'], {windowsHide:true, timeout:120000});
  const micros = Number([...stdout.matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1]);
  if (!stdout.includes('progress=end') || !micros) throw new Error('音频未能解码到结尾');
  return micros/1e6;
}

async function sha256(file) {
  const sum = createHash('sha256');
  for await (const chunk of createReadStream(file)) sum.update(chunk);
  return sum.digest('hex');
}

// 主站会跳过损坏题组。额外枚举磁盘目录，防止这类题组直接从验收分母消失。
async function listLessons(root, published) {
  const rows = [];
  for (const prefix of published ? ['public/content'] : ['public/content','private-content']) {
    const directory = path.join(root,prefix);
    if (!existsSync(directory)) continue;
    for (const group of await readdir(directory,{withFileTypes:true})) {
      if (!group.isDirectory() || group.name.startsWith('.')) continue;
      for (const name of await readdir(path.join(directory,group.name))) {
        if (!name.endsWith('.json') || name.startsWith('.')) continue;
        const file = await existingFileUnder(directory,[group.name,name]);
        rows.push({file, key:'/'+prefix.replace(/^public\//,'')+'/'+group.name+'/'+name});
      }
    }
  }
  return rows;
}

function boundaries(questions, level) {
  const starts = startOf[level];
  return starts && questions.length === 25 && questions.every((q,i) => {
    const m = q.material;
    const group = starts.findLastIndex(first => first <= i+1);
    return m?.number === group+1 && m.from === starts[group] && m.to === (starts[group+1] ?? 26)-1;
  });
}

function checkReading(paper, counters, error, review, report) {
  const reading = paper.reading;
  const blocks = reading?.blocks || [];
  const items = blocks.flatMap(b=>b.questions || []);
  const ids = numericRange(26,30);
  if (!equal(blocks.map(b=>b.questions?.length),[10,10,5,5]) || !equal(items.map(q=>q.n),ids) ||
      !equal(digits(reading?.keys),ids) || !equal(digits(reading?.options),ids)) error('reading-shape',paper.id);
  const bank = blocks[0]?.questions || [];
  if (new Set(bank.map(q=>q.key)).size !== 10 ||
      new Set(Object.values(bank[0]?.options || {}).map(s=>String(s).toLowerCase().trim())).size !== 15 ||
      !bank.every(q=>equal(q.options,bank[0].options))) error('word-bank',paper.id);
  for (const q of items) {
    counters.readingQuestions++;
    const n = q.n;
    const source = readingQuestion(paper,n)?.source;
    if (!source || !source.indexes.every(i=>filled(source.excerpts[i]?.text))) error('reading-source',paper.id,{n});
    else if (n<36) counters.blanks++;
    else if (n<46) counters.matches++;
    else counters.suggestedPassages++;
    if (!equal(reading.options?.[n],q.options) || q.key !== reading.keys?.[n]) error('reading-index',paper.id,{n});
    if (reading.explain?.[n]?.explain) counters.readingExplanations++;
    if (Object.values(q.options).some(text=>residual.test(text))) review('reading-option-cue',paper.id,{n});
    // 部分 PDF 双栏顺序与字母顺序不同，交互层按原字母排序，不改动其对应文本。
    const order = Object.keys(q.options).join('');
    if (order !== [...order].sort().join('')) report.columnOrder.push({id:paper.id,n,order});
  }
}

function checkLines(lesson, counters, error, review) {
  const {sentences, wordTimings, id, audio} = lesson;
  const ids = new Set(sentences.map(s=>String(s.id)));
  for (const key of Object.keys(wordTimings || {})) if (!ids.has(key)) review('extra-word-clock',id,{sentence:key});
  for (const [i,s] of sentences.entries()) {
    const ref = {sentence:s.id};
    const previous = sentences[i-1];
    counters.sentences++;
    if (!Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < 0 ||
        s.end <= s.start || s.end > audio.duration+.2 || s.start < previous?.start) error('line-boundary',id,ref);
    if (s.start < previous?.end-.01) review('line-overlap',id,{...ref,previous:previous.id,seconds:+(previous.end-s.start).toFixed(3)});
    if (s.end-s.start < .08) review('line-short',id,{...ref,start:s.start,end:s.end});
    // 与网页使用同一分词实现。保留英文缩写和连字符的真实边界。
    const count = transcriptWords(s.en, ()=>'').match(/data-word-index=/g)?.length || 0;
    counters.words += count;
    const ticks = wordTimings?.[s.id];
    if (!count || !Array.isArray(ticks) || ticks.length !== count*2) {
      error('word-clock-count',id,{...ref,words:count,values:ticks?.length ?? 0});
    } else if (!ticks.every((v,j)=>Number.isFinite(v) && v>=0 && v<=(s.end-s.start)*100+1 &&
      (!j || (j%2 ? v>ticks[j-1] : v>=ticks[j-1])))) {
      error('word-clock-boundary',id,ref);
    } else {
      counters.timedSentences++;
      counters.timedWords += count;
    }
  }
}

function checkLesson(lesson, raw, counters, error, review, report) {
  const {id, questions, sentences, exam, audio} = lesson;
  const level = Number(String(lesson.level).replace('CET-',''));
  checkLines(lesson,counters,error,review);
  // 拆出下一篇的报幕后，后续下标会整体移动。逐 ID 核对旧笔记锚点，再核对原文是否原样保留。
  const original = new Map(raw.sentences.map(s=>[s.id,s]));
  const transcript = rows => rows.map(s=>s.en).join(' ').replace(/\s+/g,' ').trim();
  if (transcript(sentences)!==transcript(raw.sentences)) error('transcript-changed',id);
  const seen = new Set();
  for (const s of sentences) {
    if (seen.has(s.id)) error('line-duplicate',id,{sentence:s.id});
    seen.add(s.id);
    const before = original.get(s.id);
    if (!before || s.start !== before.start || s.end !== before.end || s.en !== before.en) {
      report.lineUpdates.push({id,sentence:s.id,old:before?[before.start,before.end]:null,now:[s.start,s.end]});
    }
  }
  for (const sentence of original.keys()) if (!seen.has(sentence)) error('line-lost',id,{sentence});
  if (exam) {
    counters.fullRecordings++;
    if (!boundaries(questions,level)) error('lesson-materials',id);
    const starts = sectionStarts(lesson);
    if (!equal(exam.sections.map(s=>s.startQuestion),sectionOf[level]) ||
        !exam.sections.every((s,i)=>s.endQuestion === (exam.sections[i+1]?.startQuestion ?? 26)-1) ||
        !starts.every((s,i)=>Number.isFinite(s) && s>=0 && s<audio.duration && (!i || s>starts[i-1]))) error('exam-sections',id);
    for (const section of exam.sections) {
      counters.sections++;
      if (section.startSentence == null && section.startAudio == null) continue;
      const line = sentences.find(s=>s.id === section.startSentence);
      if (!line || !Number.isFinite(section.startAudio) || section.startAudio<line.start-.02 ||
          section.startAudio>line.end+.02) error('section-audio',id,{section:section.name});
    }
    for (const s of sentences) {
      const mark = s.en.match(range);
      if (!mark) continue;
      const group = questions[Number(mark[1])-1]?.material;
      if (!group || group.from !== Number(mark[1]) || group.to !== Number(mark[2])) {
        error('spoken-materials',id,{sentence:s.id,from:Number(mark[1]),to:Number(mark[2])});
      }
    }
  }
  const lines = new Map(sentences.map(s=>[s.id,s]));
  const entryByGroup = new Map();
  const spans = new Map((exam ? materialWindows(lesson) : []).map(span=>[span.from,span]));
  let end = 0;
  for (const [i,q] of questions.entries()) {
    const n = i+1;
    counters.lessonQuestions++;
    if (!q.options[q.answer] || (exam && (q.options.length !== 4 || (q.paperNumber ?? n) !== n))) error('lesson-key',id,{n});
    if (q.options.some(text=>residual.test(text))) error('option-cue',id,{n});
    const prompt = q.promptAudio;
    const oldPrompt = raw.questions[i]?.promptAudio;
    if (oldPrompt && (oldPrompt.start !== prompt?.start || oldPrompt.end !== prompt?.end)) {
      report.promptUpdates.push({id,n,old:[oldPrompt.start,oldPrompt.end],now:prompt?[prompt.start,prompt.end]:null});
    }
    if (prompt?.note) report.notes.push({id,n,note:prompt.note});
    if (!equal(raw.questions[i]?.evidence,q.evidence)) {
      report.evidenceUpdates.push({id,n,old:raw.questions[i]?.evidence,now:q.evidence});
    }
    if (exam) {
      counters.materials += Number(q.material?.from === n);
      counters.fullQuestions++;
      if (!prompt) report.missingPrompts.push({id,n});
      else {
        if (!Number.isFinite(prompt.start) || !Number.isFinite(prompt.end) || prompt.start < end ||
            prompt.end <= prompt.start || prompt.end > audio.duration+.2) error('prompt-boundary',id,{n});
        end = prompt.end;
        counters.promptClips++;
        if (!raw.questions[i]?.promptAudio) counters.restoredPrompts++;
      }
    }
    const from = q.material?.from;
    const lower = from===1 ? 0 : questions[from-2]?.promptAudio?.end;
    const upper = questions[from-1]?.promptAudio?.start;
    // 用学生实际点击的入口校验每一道题，而非只检查材料的首题是否标了编号。
    if (exam && from) {
      const row = sentences[materialStart(lesson,i)];
      if (n===from && row) {
        entryByGroup.set(from,row.id);
        const span = spans.get(from);
        if (!span) review('material-window-missing',id,{from,to:q.material.to});
        else if (sentences[span.first]?.id !== row.id || span.to !== q.material.to ||
                 span.end !== questions[q.material.to-1]?.promptAudio?.end) error('material-window',id,{from});
        else counters.materialWindows++;
        report.materialStarts.push({id,from,to:q.material.to,sentence:row.id,start:row.start,lower,upper,
          first:span?.first,last:span?.last,end:span?.end});
        if (/^(?:(?:section\s+)?[ABC]\b[.!:]?$|directions\b|in this section,?\s+you will hear\b|question[s]?\s+\d+\b|news\.?$)/i.test(row.en.trim()) ||
            row.kind==='direction' || row.kind==='question') review('material-direction',id,{from,sentence:row.id});
      }
      if (!row || row.id!==entryByGroup.get(from) || !Number.isFinite(lower) || !Number.isFinite(upper) ||
          row.start<lower-.01 || row.start>=upper || q.evidence.some(key=>lines.get(key)?.start<row.start)) {
        error('material-start',id,{n,from,sentence:row?.id,start:row?.start,lower,upper});
      } else counters.materialEntries++;
    }
    for (const key of q.evidence || []) {
      const line = lines.get(key);
      if (!line) error('evidence-missing',id,{n,sentence:key});
      else if (line.start < lower || line.end > upper || range.test(line.en)) {
        review('evidence-outside-passage',id,{n,sentence:key,start:line.start,end:line.end});
      }
    }
  }
}

function checkPair(paper, library, report, error) {
  const {id,level,listening} = paper;
  const target = listening?.materialPaper;
  const rows = listening?.blocks?.flatMap(b=>b.questions) || [];
  const count = report.counts;
  if (!target) {
    report.withoutRecording.push(id);
    if (rows.length || paper.lessonId || digits(listening?.keys).length) error('unpaired-listening',id);
    return;
  }
  const lesson = library.byId.get(target+'-full');
  if (!lesson || paper.lessonId !== lesson.id || target.slice(0,-1) !== id.slice(0,-1)) {
    return error('recording-id',id,{target});
  }
  count.pairedPapers++;
  if (target !== id) report.sharedListening.push({id,target});
  const ids = numericRange(1,25);
  if (!equal(rows.map(q=>q.n),ids) || !equal(digits(listening.keys),ids) ||
      !equal(digits(listening.options),ids) || !equal(listening.blocks.map(b=>b.questions[0]?.n),sectionOf[level]) ||
      !boundaries(rows,level)) error('printed-materials',id);
  for (const q of rows) {
    const n = q.n;
    const paired = lesson.questions[n-1];
    if (!paired || q.stem !== paired.prompt || q.key !== letters[paired.answer] || q.key !== listening.keys?.[n] ||
        !equal(q.options,listening.options?.[n]) || !equal(paired.options,[...letters].map(k=>q.options[k])) ||
        !equal(q.material,paired.material)) {
      error('listening-pair',id,{n,target});
      continue;
    }
    count.pairedQuestions++;
    if (Object.values(q.options).some(s=>residual.test(s))) error('printed-option-cue',id,{n});
    if (q.instructions && q.material.from !== n) error('misplaced-instruction',id,{n});
    const mark = q.instructions?.match(range);
    if (mark && (Number(mark[1]) !== n || Number(mark[2]) !== q.material.to)) error('printed-range',id,{n});
    const clip = reviewEvidence(paper,lesson,n);
    if (!clip || clip.questionIndex !== n-1 || clip.audio !== lesson.audio.src ||
        !equal(clip.evidence.map(e=>e.id),paired.evidence)) error('evidence-link',id,{n});
    else count.evidenceLinks++;
  }
}

async function checkAsset(root, ref, report, error) {
  // 资源文件名是导入时生成的标识，不一定等于文件内容摘要。核验实际文件头与非空正文。
  if (!/^[a-f0-9]{40,64}\.(?:pdf|mp3|md)$/.test(ref)) return error('asset-name',ref);
  const asset = await existingFileUnder(root,['assets',ref]);
  if (!asset?.size) return error('asset-missing',ref);
  if (ref.endsWith('.pdf')) {
    const file = await open(asset.file,'r');
    try {
      const buf = Buffer.alloc(Math.min(asset.size,1024));
      await file.read(buf);
      if (!buf.includes('%PDF-')) return error('asset-pdf',ref);
    } finally { await file.close(); }
  } else if (ref.endsWith('.md') && !(await readFile(asset.file,'utf8')).trim()) return error('asset-text',ref);
  report.counts.linkedAssets++;
}

export async function auditContent(root = rootHere, {probe = true, decode = false} = {}) {
  const published = existsSync(path.join(root,'published-papers'));
  const base = path.join(root,published?'published-papers':'private-papers');
  const counts = {
    papers:0, writing:0, translation:0, answerPages:0, answerHeadings:0, readingQuestions:0, blanks:0, matches:0, suggestedPassages:0,
    readingExplanations:0, pairedPapers:0, pairedQuestions:0, evidenceLinks:0, linkedAssets:0,
    lessons:0, lessonQuestions:0, fullRecordings:0, fullQuestions:0, sections:0, materials:0, materialEntries:0, materialWindows:0,
    promptClips:0, restoredPrompts:0, sentences:0, timedSentences:0, words:0, timedWords:0,
    audioFiles:0, audioProbed:0, audioDecoded:0, sourceDigests:0, normalizedInstructions:0
  };
  const report = {
    schema:1, edition:published?'published':'local', counts, errors:[], review:[], notes:[],
    withoutRecording:[], sharedListening:[], sharedReading:[], columnOrder:[], missingPrompts:[], promptUpdates:[], evidenceUpdates:[], lineUpdates:[], materialStarts:[], audio:[],
    limits:'校验题面与题库索引的一致性、定位可用性和时间边界。仔细阅读按用词推荐片段。内容真实性、逐字听辨和授权范围需另行核对。'
  };
  const error = (code,id,details) => report.errors.push({code,id,...details});
  const review = (code,id,details) => report.review.push({code,id,...details});
  if (probe) {
    try { await run(['-version']); }
    catch { probe = false; }
  }
  if (!probe) review('audio-probe-skipped','ffprobe');
  const library = await createCatalog(root,true)(!published);
  const seen = new Set();
  const hashes = new Map();
  for (const {key,file} of await listLessons(root,published)) {
    if (!file || !library.assets.has(key)) {
      error('lesson-skipped',key);
      continue;
    }
    try {
      const raw = await readJson(file.file);
      const lesson = library.byId.get(String(raw.id));
      if (!lesson || seen.has(lesson.id)) { error('lesson-id',key); continue; }
      seen.add(lesson.id);
      counts.lessons++;
      counts.normalizedInstructions += raw.questions.filter(q=>q.options.some(t=>residual.test(t))).length;
      checkLesson(lesson,raw,counts,error,review,report);
      const {id,audio} = lesson;
      const media = library.assets.get(audio.src);
      if (!media?.size) { error('audio-missing',id); continue; }
      const digest = await sha256(media.file);
      if (audio.sha256 && digest !== audio.sha256) error('audio-sha256',id);
      if (audio.sha256) counts.sourceDigests++;
      if (hashes.has(digest)) review('identical-audio',id,{sameAs:hashes.get(digest)});
      hashes.set(digest,id);
      const info = {id,bytes:media.size,sha256:digest,duration:audio.duration};
      report.audio.push(info);
      counts.audioFiles++;
      if (probe) {
        try {
          const meta = await audioInfo(media.file);
          counts.audioProbed++;
          Object.assign(info,meta);
          if (decode || Math.abs(meta.seconds - audio.duration) > .2) {
            try {
              info.decoded = await decodedDuration(media.file);
              counts.audioDecoded++;
            } catch (e) {
              if (e.code === 'ENOENT') review('decoder-missing',id);
              else error('audio-decode',id);
              continue;
            }
          }
          const measured = info.decoded ?? info.seconds;
          const drift = +(measured-audio.duration).toFixed(3);
          if (lesson.sentences.at(-1).end > measured+.2) error('audio-truncated',id,{drift});
          else if (Math.abs(drift) > .2) review('audio-duration',id,{drift});
        } catch { error('audio-format',id); }
      }
    } catch (e) { error('lesson-invalid',key,{type:e.name}); }
  }
  if (!counts.lessons || counts.lessons !== library.lessons.length) error('library-count','catalog');
  const papers = new Map(), assets = new Set();
  const catalog = await readJson(path.join(base,'catalog.json'));
  if (!Array.isArray(catalog) || !catalog.length) throw new TypeError('试卷目录为空或不可读取。');
  for (const row of catalog) {
    const {id} = row;
    try {
      const paper = (await paperResource(root,'/api/papers/'+id,published))?.data;
      if (!paper || papers.has(id) || ['id','level','year','month','set'].some(key=>row[key]!==paper[key])) {
        error('catalog-row',id);
        continue;
      }
      if (row.hasListening !== undefined && (Boolean(paper.listening?.materialPaper) !== row.hasListening ||
          row.hasListening && row.material !== paper.listening.materialPaper)) error('catalog-scope',id);
      papers.set(id,paper);
      counts.papers++;
      for (const part of ['writing','translation','reading','listening']) {
        const field = paper[part];
        if (!Number.isInteger(field?.page) || field.page<1 || !/^https:\/\//.test(field.source)) error('paper-source',id,{part});
        if (part === 'writing' || part === 'translation') {
          if (!filled(field?.prompt)) error('paper-prompt',id,{part});
          else counts[part]++;
          if(Number.isInteger(field?.answerPage) && field.answerPage>0 && paper.answersUrl?.endsWith('.pdf')) counts.answerPages++;
          else if(filled(field?.answerHeading) && paper.answersUrl?.endsWith('.md')) counts.answerHeadings++;
          else if(paper.answersUrl) error('answer-destination',id,{part});
          // 对已核准版次的数字做校对。OCR 漏掉一个零也会误导学生和考后讲解。
          if (part === 'writing' && paper.year >= 2021 && paper.year <= 2026) {
            const guide=writingGuide(field?.prompt);
            const [low,high]=Number(paper.level)===4?[120,180]:[150,200];
            if (guide?.min!==low || guide?.max!==high || !/\b30 minutes\b/i.test(field.prompt)) error('writing-limits',id);
          }
        }
      }
      for (const match of JSON.stringify(paper).matchAll(/\/paper-files\/([^"?#\\]+)/g)) assets.add(match[1]);
      checkReading(paper,counts,error,review,report);
      checkPair(paper,library,report,error);
    } catch (e) { error('paper-invalid',id,{type:e.name}); }
  }
  for (const paper of papers.values()) {
    for (const [i,block] of (paper.reading?.blocks || []).entries()) {
      const target = block.materialPaper || paper.reading.materialPaper;
      if (!target || target===paper.id) continue;
      const source = papers.get(target)?.reading?.blocks?.[i];
      const part = {id:paper.id,target,first:block.questions?.[0]?.n};
      if (source?.article !== block.article || !equal(source?.questions,block.questions)) error('reading-materials',paper.id,part);
      report.sharedReading.push(part);
    }
  }
  for (const file of await readdir(base)) {
    if (/^cet[46]-\d{4}-\d{2}-[123]\.json$/.test(file) && !papers.has(file.slice(0,-5))) error('paper-unlisted',file);
  }
  for (const ref of assets) await checkAsset(base,ref,report,error);
  return report;
}

async function main() {
  const {values} = parseArgs({options:{
    root:{type:'string'}, report:{type:'string'}, 'no-audio':{type:'boolean'}, decode:{type:'boolean'}, strict:{type:'boolean'}
  }});
  if (values.decode && values['no-audio']) throw new TypeError('--decode 与 --no-audio 不能同时使用。');
  const report = await auditContent(path.resolve(values.root || rootHere),{probe:!values['no-audio'],decode:values.decode});
  if (values.report) await writeFile(values.report,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  const {counts:c,errors,review,withoutRecording,missingPrompts} = report;
  console.log(`${c.papers} 套试卷 · ${c.readingQuestions} 道阅读 · ${c.pairedPapers} 套已配原声 · ${c.evidenceLinks} 道听力证据 · ${c.linkedAssets} 份关联资料`);
  console.log(`${c.audioProbed}/${c.audioFiles} 条音轨实测 · ${c.audioDecoded} 条完整解码 · ${c.promptClips}/${c.fullQuestions} 个整卷题干 · ${c.timedSentences}/${c.sentences} 句 · ${c.timedWords}/${c.words} 个词级时间`);
  console.log(`未配录音 ${withoutRecording.length} 套，缺题干片段 ${missingPrompts.length} 道，错误 ${errors.length} 项，待核对 ${review.length} 项`);
  if (!values.report) console.log(JSON.stringify({errors,review,withoutRecording,missingPrompts},null,2));
  if (errors.length || (values.strict && (review.length || missingPrompts.length))) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error=>{console.error('题库审计未完成，'+error.message);process.exitCode=1;});
}
