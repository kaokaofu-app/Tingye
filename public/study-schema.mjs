import {skillPrefix,validSkillEntry} from './skill-state.mjs';

// 备份是外部输入。这里只接受听页实际使用的学习字段，不允许文件指定任意存储键。
export const STUDY = 'tingye.study.v1';
export const CURRENT_EXAM = 'tingye.exam.v1';
export const LAST_PAPER = 'tingye.paper.last';
export const groups = ['lessons', 'words', 'papers', 'corrections', 'results', 'drills', 'markers','skills'];
export const emptyData = () => Object.fromEntries(groups.map(group => [group, {}]));
export const countsOf = data => Object.fromEntries(groups.map(group => [group, Object.keys(data[group]||{}).length]));
export const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

const own = Object.hasOwn;
const paperId = /^cet[46]-\d{4}-(?:0[1-9]|1[0-2])-[123]$/;
const safeName = name => !['__proto__','constructor','prototype'].includes(name);
const isId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/.test(id) && safeName(id);
const validId = id => isId(id) || Number.isSafeInteger(id);
const idOrEmpty = value => value === '' || validId(value);
const integer = (n, max, min = 0) => Number.isSafeInteger(n) && n >= min && n <= max;
const scalar = (n, max, min = 0) => Number.isFinite(n) && n >= min && n <= max;
const text = (value, max) => typeof value === 'string' && value.length <= max && !value.includes('\0');
const milliseconds = n => integer(n, 253402300799999);
const isoDate = value => text(value, 24) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const keys = value => Object.keys(value);
const all = (list, max, valid) => Array.isArray(list) && list.length <= max && list.every(valid);
const question = (n, part) => integer(n, 55, 1) && (part === 'listening' ? n <= 25 : part === 'reading' && n >= 26);
const letter = (value, n) => typeof value === 'string' && (n <= 25 || n >= 46 ? /^[A-D]$/ : n <= 35 ? /^[A-O]$/ : /^[A-Z]$/).test(value);

// 对象逐层检查。不能把未知字段带进下一个版本，尤其是登录、配对、偏好及 AI 配置。
function shape(value, fields) {
  return isObject(value) && keys(value).every(k => fields.includes(k));
}
function dictionary(value, max, valid) {
  if (!isObject(value) || keys(value).length > max) return false;
  return Object.entries(value).every(([k,v]) => safeName(k) && valid(k,v));
}
function optional(row, key, valid) {
  return !own(row, key) || valid(row[key]);
}
function review(row, n) {
  return shape(row, ['attempts','lastAt','choice','anchor','stage']) &&
    integer(row.attempts, 1e7, 1) && milliseconds(row.lastAt) && row.lastAt > 0 && milliseconds(row.anchor) &&
    // 与复习排程共用时间约束，防止恢复出「已订正却永远算不出复习日」的记录。
    (row.stage === 0 ? row.anchor === 0 : row.anchor > 0 && row.anchor <= row.lastAt) &&
    // 整卷重做时允许再次漏答。只有已退回待订正的记录可以没有本次选项。
    integer(row.stage, 5) && (letter(row.choice, n) || (n <= 25 && integer(row.choice, 11)) ||
      (row.choice === '' && row.stage === 0 && row.anchor === 0));
}
function answer(row) {
  return shape(row, ['selected','attempts','at','firstWrong','review']) &&
    integer(row.selected, 11, -1) && optional(row, 'attempts', x => integer(x, 1e7)) &&
    optional(row, 'at', milliseconds) && optional(row, 'firstWrong', x => integer(x, 11, -1)) &&
    optional(row, 'review', x => review(x, 1));
}
export function validLesson(row) {
  return shape(row, ['index','position','answers','drafts','notes','pins']) &&
    optional(row, 'index', x => integer(x, 9999)) && optional(row, 'position', x => scalar(x, 86400)) &&
    optional(row, 'answers', map => dictionary(map, 10000, (k,v) => isId(k) && answer(v))) &&
    optional(row, 'drafts', map => dictionary(map, 10000, (k,v) => isId(k) && integer(v, 11))) &&
    optional(row, 'notes', map => dictionary(map, 10000, (k,v) => isId(k) && text(v, 4000))) &&
    // 只存句子标识与收藏时间。不能从备份恢复任意音频地址或播放指令。
    optional(row, 'pins', map => dictionary(map, 10000, (k,v) => isId(k) && milliseconds(v) && v>0));
}
export function hasLessonWork(lesson) {
  return Boolean(lesson.index || lesson.position || ['answers','drafts','notes','pins'].some(k => keys(lesson[k] || {}).length));
}
function wordReview(c) {
  return shape(c, ['stability','stabilityFast','difficulty','dueAt','lastReviewAt','state','scheduleStatus',
    'cardId','reps','lapses','scheduledDays','learningStep']) &&
    scalar(c.stability, 1e9) && scalar(c.stabilityFast, 1e9) && scalar(c.difficulty, 10) &&
    isoDate(c.dueAt) && (c.lastReviewAt === null || isoDate(c.lastReviewAt)) && integer(c.state, 3) &&
    ['new','learning','review','relearning'].includes(c.scheduleStatus) &&
    validId(c.cardId) && integer(c.reps, 1e7) && integer(c.lapses, c.reps) &&
    scalar(c.scheduledDays, 1e6) && integer(c.learningStep, 1000);
}
function validWord(key, word) {
  return safeName(key) && shape(word, ['term','meaning','lessonId','lessonTitle','lineId','at','review','reading']) &&
    text(word.term, 240) && key !== '' && key === word.term.trim().toLocaleLowerCase('en') &&
    text(word.meaning, 1000) && optional(word, 'lessonId', idOrEmpty) && optional(word, 'lineId', idOrEmpty) &&
    optional(word, 'lessonTitle', x => text(x, 500)) && optional(word, 'at', milliseconds) &&
    optional(word, 'reading', r => shape(r,['paper','number','text','start']) && !word.lessonId &&
      typeof r.paper==='string' && paperId.test(r.paper) && question(r.number,'reading') &&
      text(r.text,600) && r.text.trim()!=='' && integer(r.start,r.text.length-1)) &&
    optional(word, 'review', wordReview);
}

function answersOf(row, part, bankOnly = false) {
  return dictionary(row, bankOnly ? 10 : 30, (key,v) => {
    const n = Number(key);
    return String(n) === key && question(n, part) && (!bankOnly || (n >= 26 && n <= 35)) && letter(v, n);
  });
}
function score(row) {
  return integer(row.right, 55) && integer(row.wrong, 55) && integer(row.blank, 55) &&
    integer(row.right + row.wrong + row.blank, 55, 1) &&
    optional(row,'submittedAt',milliseconds) && optional(row,'elapsedMs',milliseconds);
}
function result(row) {
  // 旧成绩保留历史原貌。重做时只对本轮词库实行互斥，不改写旧卷得分。
  return shape(row, ['answers','drafts','right','wrong','blank','submittedAt','elapsedMs']) && score(row) &&
    shape(row.answers, ['listening','reading']) && answersOf(row.answers.listening, 'listening') &&
    answersOf(row.answers.reading, 'reading') &&
    row.right + row.wrong === keys(row.answers.listening).length + keys(row.answers.reading).length &&
    shape(row.drafts, ['writing','translation']) &&
    text(row.drafts.writing, 200000) && text(row.drafts.translation, 200000);
}
function attempt(row) {
  return shape(row, ['round','result','history']) && integer(row.round, 1e6) &&
    optional(row,'result', x => x === null || result(x)) &&
    optional(row,'history', list => all(list, 10000, (v,i) =>
      // 当前成绩可能来自没有计时字段的老版本。历史摘要自第一版起就需要时间，未知时写 0。
      shape(v, ['round','submittedAt','elapsedMs','right','wrong','blank']) && score(v) &&
      milliseconds(v.submittedAt) && milliseconds(v.elapsedMs) &&
      integer(v.round, row.round - 1) && (i === 0 || v.round > list[i-1].round)));
}
const roundEntry = /^(?:r([1-9]\d{0,5})\.)?(?:((?:reading|listening))\.([1-9]\d?)|((?:writing|translation)\.(?:draft|revision)|reading\.word-bank|exam\.(?:session|elapsed-ms|updated-ms|audio-ms|position|flag\.[1-9]\d?)))$/;
function paperField(name, value, round) {
  if (name === 'attempt') return attempt(value);
  const m = roundEntry.exec(name);
  if (!m || Number(m[1] || 0) > round) return false;
  if (m[2]) return question(+m[3], m[2]) && (value === '' || letter(value, +m[3]));
  const field = m[4];
  if (field.endsWith('.draft')) return text(value, 200000);
  if (field.endsWith('.revision')) return text(value, 24000);
  if (field === 'reading.word-bank') {
    return answersOf(value, 'reading', true) && new Set(Object.values(value)).size === keys(value).length;
  }
  if (field === 'exam.session') {
    return shape(value, ['elapsed','flagged']) && optional(value,'elapsed', x => scalar(x, 1e10)) &&
      optional(value,'flagged', list => all(list, 55, n => integer(n, 55, 1)));
  }
  if (field === 'exam.position') return text(value, 24) && /^(?:q(?:[1-9]|[1-4]\d|5[0-5])|part-writing|part-translation)$/.test(value);
  if (field.startsWith('exam.flag.')) return +field.slice(10) <= 55 && ['0','1'].includes(value);
  return text(value, 15) && /^\d+$/.test(value) && milliseconds(+value);
}
function correction(key, row) {
  return shape(row, ['paper','title','part','n','first','done','review']) &&
    text(row.paper, 20) && paperId.test(row.paper) && question(row.n, row.part) &&
    key === row.paper + '.' + row.part + '.' + row.n && text(row.title, 500) &&
    (row.first === '' || letter(row.first,row.n)) && typeof row.done === 'boolean' &&
    optional(row, 'review', x => review(x,row.n) && row.done === (x.stage > 0));
}
function completedExam(id, row) {
  return isId(id) && shape(row, ['id','paperId','status','choices','flags','finishedAt','reason']) &&
    row.status === 'done' && id === row.paperId && isId(row.id) && milliseconds(row.finishedAt) &&
    all(row.choices, 1000, n => n === null || integer(n,11)) && row.choices.length > 0 &&
    optional(row, 'flags', list => all(list, row.choices.length, x => typeof x === 'boolean') && list.length === row.choices.length) &&
    optional(row, 'reason', value => ['manual','time'].includes(value));
}
export function portableExam(row) {
  // 正常归档与交卷中断后的已完成成绩都走同一白名单，不携带窗口所有者、计时和播放游标。
  if (!isObject(row) || row.status !== 'done') return null;
  const value = Object.fromEntries(['id','paperId','status','choices','flags','finishedAt','reason']
    .filter(k => own(row,k)).map(k => [k,row[k]]));
  return completedExam(value.paperId,value) ? value : null;
}
function drill(key, row) {
  const [mode, lesson, line, variant, ...rest] = key.split('.');
  if (!isId(lesson) || !isId(line) || rest.length) return false;
  if (mode === 'historical') {
    return variant === undefined && shape(row, ['text','correct']) && text(row.text,6000) &&
      optional(row, 'correct', x => typeof x === 'boolean');
  }
  if (!shape(row, ['values','text']) || !text(row.text,6000)) return false;
  if (mode === 'cloze') return /^(?:normal|hard|custom(?:[1-9]\d|100))$/.test(variant) &&
    all(row.values, 1000, x => x === null || text(x,100));
  if (mode === 'choice') return (variant === undefined || variant === 'all') &&
    all(row.values, 1000, x => x === null || integer(x,9999));
  return ['dictation','blind'].includes(mode) && variant === undefined && Array.isArray(row.values) && !row.values.length;
}
function markers(key, list) {
  return isId(key) && all(list, 20, range => shape(range, ['start','end']) &&
    scalar(range.start, 86400) && scalar(range.end, 86400, range.start + .25));
}

// 对可信的本机快照可跳过单项损坏的旧记录。对外部文件一定整份拒绝，避免只导入半份成绩。
const validators = {
  lessons: (key, row) => isId(key) && validLesson(row),
  words: validWord,
  papers: (key, row) => paperId.test(key) && dictionary(row, 20000,
    (name,v) => paperField(name, v, row.attempt?.round || 0)) && keys(row).length > 0,
  corrections: correction, results: completedExam, drills: drill, markers, skills:validSkillEntry
};
const groupLimits = {lessons:2000, words:30000, papers:200, corrections:11000, results:2000, drills:50000, markers:2000, skills:1200};
const validLastPaper = path => text(path, 80) && /^cet[46]-\d{4}-(?:0[1-9]|1[0-2])-[123]\/(?:writing|listening|reading|translation)$/.test(path);
// 分篇位置跟随同一份整卷进度，不能借此把音量、显示偏好或其他私有配置带入备份。
function validLastUnit(unit, lessonId) {
  return typeof lessonId === 'string' && (unit === null || (
    lessonId.endsWith('-full') && paperId.test(lessonId.slice(0,-5)) &&
    shape(unit,['id','from']) && unit.id === lessonId && integer(unit.from,25,1)
  ));
}
export function validData(data) {
  if (!shape(data, [...groups,'lastLesson','lastPaper','lastUnit'])) return false;
  // 旧版 v1 没有读写专项。先按原样校验，不补空字段，以保留当时计算的校验码。
  if (!groups.every(group => group==='skills'&&!own(data,group)||dictionary(data[group], groupLimits[group], validators[group]))) return false;
  return optional(data,'lastLesson', id => validId(id) && own(data.lessons, id)) &&
    optional(data,'lastUnit', unit => validLastUnit(unit,data.lastLesson)) &&
    optional(data,'lastPaper', path => validLastPaper(path) && own(data.papers, path.split('/')[0]));
}
export const prefixes = {
  skills: skillPrefix,
  papers: 'tingye.paper.', corrections: 'tingye.correction.', results: 'tingye.exam.result.v1.',
  drills: 'tingye.drills.', historical: 'tingye.dictation.', markers: 'tingye.intensive.v1.ab.'
};
export function selectedKey(name) {
  return name === STUDY || name === LAST_PAPER ||
    (name.startsWith(prefixes.papers) && /^cet[46]-\d{4}-\d{2}-[123]\./.test(name.slice(prefixes.papers.length))) ||
    name.startsWith(prefixes.corrections) || name.startsWith(prefixes.results) || name.startsWith(prefixes.skills) ||
    name.startsWith(prefixes.historical) || name.startsWith(prefixes.markers) ||
    /^tingye\.drills\.(?:blind|choice|dictation|cloze)\./.test(name);
}
export function drillKey(name) {
  return name.startsWith('historical.') ? prefixes.historical + name.slice(11) : prefixes.drills + name;
}
export function extractData(entries, prepareLesson) {
  const data = emptyData();
  let damaged = 0, study = {};
  function add(group, key, value) {
    if (!safeName(key) || !validators[group](key,value)) { damaged++; return; }
    if (group !== 'lessons' || hasLessonWork(value)) data[group][key] = value;
  }
  if (entries.has(STUDY)) {
    try {
      study = JSON.parse(entries.get(STUDY));
      if (!isObject(study)) { damaged++; study = {}; }
    } catch { damaged++; }
    for (const group of ['lessons','words']) {
      if (!own(study,group)) continue;
      if (!isObject(study[group])) { damaged++; continue; }
      for (const [key, value] of Object.entries(study[group])) {
        // 只在本机存档副本中先隔离已知试卷的越界选项，避免连同整课的笔记一起丢出备份。
        // 外部备份始终要通过完整的 validData 与校验码，不经过这个容错入口。
        if (group === 'lessons') prepareLesson?.(key,value);
        add(group,key,value);
      }
    }
  }
  const papers = new Map();
  for (const [name,raw] of entries) {
    if (name === STUDY || name === LAST_PAPER) continue;
    if (name.startsWith(prefixes.papers)) {
      const [id, ...parts] = name.slice(prefixes.papers.length).split('.');
      const key = parts.join('.');
      if (!paperId.test(id) || (key !== 'attempt' && !roundEntry.test(key))) continue;
      if (!papers.has(id)) papers.set(id, {});
      // 纸笔草稿和单项选择一直按原字符串存储。只解码明确标记的 JSON。
      const isJSON = key === 'attempt' || key.endsWith('exam.session') || key.endsWith('reading.word-bank');
      try { papers.get(id)[key] = isJSON ? JSON.parse(raw) : raw; }
      catch { papers.get(id)[key] = false; }
      continue;
    }
    try {
      const group = Object.keys(prefixes).find(k => name.startsWith(prefixes[k]));
      const key = name.slice(prefixes[group].length), row = JSON.parse(raw);
      if (group === 'results') {
        // 成绩不需要活动标签页、播放游标或会话所有者。保留恢复成绩页用的字段即可。
        add('results',key,portableExam(row));
      } else if (group === 'historical') add('drills','historical.' + key,row);
      else add(group,key,row);
    } catch { damaged++; }
  }
  for (const [id,row] of papers) add('papers',id,row);
  if (validId(study.lastLesson) && own(data.lessons,study.lastLesson)) data.lastLesson = study.lastLesson;
  const unit = study.prefs?.lastUnit;
  // 无分篇时沿用旧备份的形状，只有可恢复的位置才需要新字段。
  if (unit != null && data.lastLesson !== undefined) {
    if (validLastUnit(unit,data.lastLesson)) data.lastUnit = {id:unit.id,from:unit.from};
    else damaged++;
  }
  const lastPaper = entries.get(LAST_PAPER);
  if (validLastPaper(lastPaper) && own(data.papers,lastPaper.split('/')[0])) data.lastPaper = lastPaper;
  return {data, damaged};
}
