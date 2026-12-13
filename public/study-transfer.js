import {
  CURRENT_EXAM, LAST_PAPER, STUDY, countsOf, drillKey, emptyData, extractData, groups, hasLessonWork,
  isObject, portableExam, prefixes, selectedKey, validData, validLesson
} from './study-schema.mjs';
import {validExam,completedAttempt} from './exam-state.mjs';
import {checkedAnswer, validListeningChoice} from './listening-history.mjs';

const format = 'tingye.study.backup';
const version = 1;
const sizeLimit = 16 * 1024 * 1024;
const previews = new WeakMap();
const stale = '本机的学习记录已变化，请重新选择备份并预览。';
const unreadable = '当前浏览器无法读取学习记录，请检查网站存储权限。';
const invalid = '这份备份不完整或内容有误，请重新从听页导出。';
const tooLarge = '备份超过 16 MB，请检查是否选错文件。';
const own = Object.hasOwn;

class TransferError extends Error {}
function fail(message) { throw new TransferError(message); }
function storageFailure(error) {
  if (error instanceof TransferError) throw error;
  fail(unreadable);
}
function snapshot(storage) {
  const values = new Map();
  // 先筛选键名再读值。绝不把整个 localStorage 或呈现页面的临时会话写进文件。
  for (let i = 0, n = storage.length; i < n; i++) {
    const key = storage.key(i);
    if (!key || !selectedKey(key)) continue;
    const value = storage.getItem(key);
    if (value !== null) values.set(key, value);
  }
  return values;
}
function same(left, right) {
  if (left.size !== right.size) return false;
  for (const [key,value] of right) if (left.get(key) !== value) return false;
  return true;
}
function examIndex(library) {
  // 目录加载失败时不能据「找不到这套卷」放行一场可能仍在进行的考试。
  if (!Array.isArray(library) || !library.length) return null;
  return new Map(library.filter(l => l.exam && l.audio?.src && l.questions?.length).map(l => [l.id,l]));
}
function lessonChecks(library) {
  const questions = new Map();
  for (const lesson of library || []) {
    const rows = new Map();
    for (const q of lesson.questions || []) {
      if (!q.id || !Array.isArray(q.options) || !q.options.length) continue;
      // 专项题组把草稿存在本课，核对结果存在所属整卷。只有同一来源、同一题号才算冲突。
      rows.set(q.id,{q,slot:(lesson.parentPaperId || lesson.id)+'.'+q.id});
    }
    questions.set(lesson.id,rows);
  }
  const slot = (id,key) => questions.get(id)?.get(key)?.slot;
  let invalid = 0;
  function prepare(id,lesson) {
    const rows = questions.get(id);
    if (!rows || !isObject(lesson)) return;
    for (const [key,{q}] of rows) {
      if (isObject(lesson.drafts) && own(lesson.drafts,key) && !validListeningChoice(q,lesson.drafts[key])) {
        delete lesson.drafts[key];
        invalid++;
      }
      if (!isObject(lesson.answers) || !own(lesson.answers,key)) continue;
      const a = checkedAnswer(q,lesson.answers[key]);
      // 漏答的 -1 有业务含义，不能和越界选项一起移除。只隔离出错字段，保留有效答案及其他题。
      if (!a) {
        delete lesson.answers[key];
        invalid++;
        continue;
      }
      if (a !== lesson.answers[key]) {
        lesson.answers[key] = a;
        invalid++;
      }
      const choice = a.review?.choice;
      if (choice != null && choice !== '' && !validListeningChoice(q,typeof choice === 'string' && /^[A-Z]$/.test(choice)
        ? choice.charCodeAt(0)-65 : choice)) {
        delete a.review;
        invalid++;
      }
    }
  }
  function report(warnings,importing) {
    if (invalid) warnings.push('有 '+invalid+' 项精听选择与实际选项不符，'+
      (importing?'未纳入导入，请保留原备份。':'已留在本机，未写入备份。'));
  }
  return {slot,prepare,report};
}
function assertNoExam(storage, papers, warnings) {
  const raw = storage.getItem(CURRENT_EXAM);
  if (!raw) return;
  let exam;
  try { exam = JSON.parse(raw); } catch {
    warnings?.push('本机的模考会话无法读取，导入会保留原记录。');
    return;
  }
  if (exam?.status !== 'active') return;
  if (!papers) fail('暂时无法核对本机的模考状态，请在题库载入后重试。');
  const paper = papers.get(exam.paperId);
  if (validExam(exam,paper)) {
    // 写完归档后若浏览器中断，考场按同一场次的已交卷状态恢复。不能让残留指针再锁住备份。
    const prior = storage.getItem(prefixes.results + exam.paperId);
    let archived;
    try { archived = JSON.parse(prior); } catch { /* 无法证实已交卷，继续保护正在作答的模考。 */ }
    if (completedAttempt(exam,archived,paper)) return;
    fail('听力模考进行中，请交卷或退出模考后再导入。');
  }
  // 与考场使用同一套恢复条件。残留的旧版会话无法在考场中交卷，且迁移永远不会写入会话键。
  warnings?.push('本机有一场无法恢复的旧模考，导入会保留原记录。');
}
function checkResults(data, papers, warnings, importing) {
  if (!papers || !Object.keys(data.results).length) return;
  let unknown = 0, invalid = 0;
  for (const [id,result] of Object.entries(data.results)) {
    const paper = papers.get(id);
    if (!paper) { unknown++; continue; }
    if (!validExam(result,paper)) {
      // 这里只过滤当前备份副本。原设备数据和用户选中的源文件都保持原样。
      delete data.results[id];
      invalid++;
    }
  }
  if (invalid) warnings.push('有 '+invalid+' 份模考成绩与当前试卷不符，'+
    (importing?'不参与导入，请保留原备份。':'已留在本机，未写入备份。'));
  // 不同版本可能有不同题库，缺少对应试卷时保留可携带的成绩，并说明显示限制。
  if (unknown) warnings.push('有 '+unknown+' 份模考成绩在当前题库中找不到试卷，仍可备份和迁移，暂不计入学习报告。');
}
function recoverScore(raw, results, papers, warnings) {
  if (!raw) return false;
  let pending;
  try { pending = JSON.parse(raw); } catch { return false; }
  if (pending?.status !== 'done' || pending.pendingStudy !== true) return false;
  const record = portableExam(pending);
  if (!record || !validExam(record,papers?.get(record.paperId))) {
    warnings.push('一份待归档的模考成绩暂时无法核对，未写入备份。请保留本机数据。');
    return true;
  }
  const previous = results[record.paperId];
  if (previous && (previous.id === record.id || previous.finishedAt >= record.finishedAt)) return false;
  // 只补备份副本中的最新成绩，不回写浏览器，不重新交卷或给错题重复记分。
  results[record.paperId] = record;
  warnings.push('已从交卷记录中找回 1 份待归档的成绩。错题记录可能尚未保存完整，请保留本机数据。');
  return true;
}

// CRC-32 仅检测跨设备传输中的意外损坏，不代替字段校验，也不提供签名或加密。
const crcTable = Uint32Array.from({length:256}, (_,n) => {
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0);
  return n;
});
function checksum(createdAt, data) {
  let crc = -1;
  for (const byte of new TextEncoder().encode(JSON.stringify([format,version,createdAt,data]))) {
    crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  }
  return ((crc ^ -1) >>> 0).toString(16).padStart(8,'0');
}
export async function exportStudy({library} = {}) {
  let entries, current;
  try { entries = snapshot(localStorage); current = localStorage.getItem(CURRENT_EXAM); }
  catch (error) { storageFailure(error); }
  const checks = lessonChecks(library);
  const {data, damaged} = extractData(entries,checks.prepare);
  const warnings = damaged ? ['有 ' + damaged + ' 项旧记录损坏或格式不支持，已保留在本机，未写入备份。'] : [];
  checks.report(warnings,false);
  const papers = examIndex(library);
  checkResults(data,papers,warnings,false);
  const needsReview = recoverScore(current,data.results,papers,warnings);
  if (!validData(data)) fail('学习记录数量超出本版备份支持的范围，请暂时保留本机记录。');
  const createdAt = new Date().toISOString();
  const json = JSON.stringify({format, version, createdAt, data, checksum:checksum(createdAt,data)});
  const blob = new Blob([json], {type:'application/json;charset=utf-8'});
  if (blob.size > sizeLimit) fail('学习记录超过本版支持的 16 MB，暂未导出，请保留本机数据。');
  const filename = '听页学习备份-' + createdAt.slice(0,19).replace(/:/g,'-') + 'Z.json';
  return {blob, filename, createdAt, counts:countsOf(data), warnings, needsReview};
}

async function decode(file) {
  if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || typeof file.arrayBuffer !== 'function') {
    fail('请先选择听页导出的 JSON 备份文件。');
  }
  if (file.size > sizeLimit) fail(tooLarge);
  let bytes;
  try { bytes = await file.arrayBuffer(); }
  catch { fail('无法读取这份文件，请重新选择备份。'); }
  if (bytes.byteLength !== file.size) fail(invalid);
  let fileData;
  try { fileData = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(bytes)); }
  catch { fail('文件格式无法识别，请选择听页导出的 JSON 备份。'); }
  if (!isObject(fileData) || fileData.format !== format) fail('请使用听页导出的学习备份。');
  if (fileData.version !== version) fail('暂不支持这个备份版本，请从最新的听页重新导出。');
  const {createdAt, data} = fileData;
  // 先做有明确层数和条数上限的结构检查，再序列化校验。深层嵌套等异常输入不会送进递归合并。
  if (Object.keys(fileData).length !== 5 || typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt)) ||
      new Date(createdAt).toISOString() !== createdAt || !validData(data) ||
      fileData.checksum !== checksum(createdAt,data)) fail(invalid);
  return {createdAt,data};
}

function readStudy(entries) {
  if (!entries.has(STUDY)) return {};
  let study;
  try { study = JSON.parse(entries.get(STUDY)); } catch { /* 不能用新记录静默覆盖损坏的旧数据。 */ }
  if (!isObject(study) || ['lessons','words'].some(k => own(study,k) && !isObject(study[k]))) {
    fail('本机的学习记录格式异常。为保护原记录，本次未导入，请先保留原设备上的备份。');
  }
  return study;
}
function fillLesson(local, incoming) {
  if (!validLesson(local)) return false;
  // 空壳题组是首次打开精听时自动创建的。只要已有实际进度，就不挪动本机播放位置。
  if (!hasLessonWork(local)) {
    if (!hasLessonWork(incoming)) return false;
    Object.assign(local,incoming);
    return true;
  }
  let changed = false;
  for (const group of ['answers','drafts','notes','pins']) {
    for (const [key,value] of Object.entries(incoming[group] || {})) {
      // 同一题的草稿和已答记录互斥。不能用别处的旧答案掩盖本机尚未提交的选择。
      const occupied = group === 'notes'||group==='pins' ? own(local[group] || {},key) :
        own(local.answers || {},key) || own(local.drafts || {},key);
      if (!occupied) {
        (local[group] ??= {})[key] = value;
        changed = true;
      }
    }
  }
  return changed;
}
function plan(data, entries, warnings, checks) {
  const writes = new Map(), added = countsOf(emptyData()), counts = countsOf(data);
  const occupied = new Set(), paperIds = new Set();
  const keptLines = new Set();
  const keptQuestions = new Set();
  let skippedDictations = 0;
  for (const key of entries.keys()) {
    const match = /^tingye\.(?:paper|correction)\.(cet[46]-\d{4}-\d{2}-[123])\./.exec(key);
    if (match) occupied.add(match[1]);
  }
  // 答题卡、回合、订正一起保护，避免把 A 设备的提交结果与 B 设备的新草稿拼成一套卷。
  for (const [id,row] of Object.entries(data.papers)) {
    if (occupied.has(id)) continue;
    for (const [field,value] of Object.entries(row)) {
      if (field !== 'attempt') writes.set(prefixes.papers + id + '.' + field,
        typeof value === 'string' ? value : JSON.stringify(value));
    }
    if (row.attempt) writes.set(prefixes.papers + id + '.attempt', JSON.stringify(row.attempt));
    paperIds.add(id);
    added.papers++;
  }
  if (!entries.has(LAST_PAPER) && data.lastPaper && paperIds.has(data.lastPaper.split('/')[0])) {
    writes.set(LAST_PAPER,data.lastPaper);
  }
  for (const group of ['corrections','results','drills','markers','skills']) {
    for (const [key,row] of Object.entries(data[group]||{})) {
      // 旧版听写核对结果是新版草稿的回退来源。分开判断会让外来草稿盖住本机的旧答案。
      // 只查导入前快照，空设备要能同时接收同一句的草稿和核对结果。
      const line = group === 'drills' && /^(?:historical|dictation)\.(.+)$/.exec(key)?.[1];
      if (line && (entries.has(drillKey('historical.'+line)) || entries.has(drillKey('dictation.'+line)))) {
        keptLines.add(line);
        skippedDictations++;
        continue;
      }
      const target = group === 'drills' ? drillKey(key) : prefixes[group] + key;
      if (entries.has(target)) continue;
      if (group === 'corrections') {
        if (occupied.has(row.paper)) continue;
        paperIds.add(row.paper);
      }
      writes.set(target,JSON.stringify(row));
      added[group]++;
    }
  }
  if (skippedDictations) warnings.push('保留本机 '+keptLines.size+' 句听写，跳过文件中对应的 '+
    skippedDictations+' 条草稿或核对记录。');
  if (counts.lessons || counts.words) {
    const study = readStudy(entries);
    const lessons = study.lessons ??= {}, words = study.words ??= {};
    const restoreLast = !Object.values(lessons).some(l => !validLesson(l) || hasLessonWork(l));
    // 使用导入前的快照。不能让文件中排在前面的题组和后面的整卷互相排除。
    const localSlots = new Set();
    for (const [id,lesson] of Object.entries(lessons)) {
      for (const group of ['answers','drafts']) {
        for (const key of Object.keys(lesson?.[group] || {})) {
          const slot = checks.slot(id,key);
          if (slot) localSlots.add(slot);
        }
      }
    }
    for (const [key,lesson] of Object.entries(data.lessons)) {
      for (const group of ['answers','drafts']) {
        for (const question of Object.keys(lesson[group] || {})) {
          const slot = checks.slot(key,question);
          if (localSlots.has(slot)) {
            keptQuestions.add(slot);
            delete lesson[group][question];
          }
        }
      }
      const local = own(lessons,key) ? lessons[key] : {};
      if (fillLesson(local,lesson)) {
        lessons[key] = local;
        added.lessons++;
      }
    }
    if (added.lessons && restoreLast && data.lastLesson !== undefined) {
      study.lastLesson = data.lastLesson;
      // 仅在空设备接收播放位置时同步分篇。旧文件没有此字段，要清掉空壳课程遗留的分篇指针。
      if (data.lastUnit && study.prefs == null) study.prefs = {};
      if (isObject(study.prefs) && (data.lastUnit || own(study.prefs,'lastUnit'))) {
        study.prefs.lastUnit = data.lastUnit ?? null;
      }
    }
    for (const [key,word] of Object.entries(data.words)) {
      if (own(words,key)) continue;
      words[key] = word;
      added.words++;
    }
    // 唯一会改写已有值的聚合记录最后写入，尽量缩短恢复窗口。
    if (added.lessons || added.words) writes.set(STUDY, JSON.stringify(study));
  }
  const skipped = Object.fromEntries(groups.map(k => [k,counts[k] - added[k]]));
  return {counts,added,skipped,writes,paperIds,heldAnswers:keptQuestions.size};
}
export async function previewStudy(file, {library} = {}) {
  const {createdAt,data} = await decode(file);
  const papers = examIndex(library), warnings = [];
  let entries;
  try { assertNoExam(localStorage,papers,warnings); entries = snapshot(localStorage); }
  catch (error) { storageFailure(error); }
  checkResults(data,papers,warnings,true);
  const checks = lessonChecks(library);
  for (const [id,lesson] of Object.entries(data.lessons)) {
    checks.prepare(id,lesson);
    if (!hasLessonWork(lesson)) {
      delete data.lessons[id];
      if (id === data.lastLesson) {
        delete data.lastLesson;
        delete data.lastUnit;
      }
    }
  }
  checks.report(warnings,true);
  const {counts,added,skipped,writes,paperIds,heldAnswers} = plan(data, entries, warnings, checks);
  if (skipped.papers || skipped.corrections) warnings.push('本机已开始的整卷和它的订正记录一起保留。');
  const preview = Object.freeze({createdAt, counts:Object.freeze(counts), added:Object.freeze(added),
    skipped:Object.freeze(skipped), heldAnswers, warnings:Object.freeze(warnings), canApply:writes.size > 0});
  // 界面只持有预览摘要。文件内容、待写键和值不由“确认”按钮或 DOM 提供。
  previews.set(preview,{entries,writes,paperIds,papers});
  return preview;
}

function commit(storage, {entries,writes,papers}) {
  assertNoExam(storage,papers);
  if (!same(snapshot(storage),entries)) fail(stale);
  const written = [], expected = new Map(entries);
  try {
    for (const [key,value] of writes) {
      if (storage.getItem(key) !== (entries.get(key) ?? null)) fail(stale);
      storage.setItem(key,value);
      written.push(key);
      expected.set(key,value);
    }
    assertNoExam(storage,papers);
    if (!same(snapshot(storage),expected)) fail(stale);
  } catch (error) {
    // localStorage 不支持多键事务。异常时按相反顺序撤销，遇到其他标签的新写入则保留它并明确提示。
    let restored = true;
    for (const key of written.reverse()) {
      try {
        if (storage.getItem(key) !== writes.get(key)) { restored = false; continue; }
        if (entries.has(key)) storage.setItem(key,entries.get(key));
        else storage.removeItem(key);
        if (storage.getItem(key) !== (entries.get(key) ?? null)) restored = false;
      } catch { restored = false; }
    }
    if (!restored) fail('导入中断，部分记录已变化，未能全部撤销。请保留备份并刷新核对。');
    if (error?.name === 'QuotaExceededError') fail('浏览器存储空间不足，已撤销本次导入。请保留备份和本机学习数据。');
    if (error instanceof TransferError) throw error;
    fail('无法保存到此浏览器，已撤销本次导入。请检查网站存储权限。');
  }
}
export async function applyStudy(preview, {confirmed = false} = {}) {
  const transfer = previews.get(preview);
  if (!transfer) fail('预览已失效，请重新选择备份。');
  if (confirmed !== true) fail('请先核对预览并确认导入。');
  if (!preview.canApply) fail('没有需要补充的新记录。');
  previews.delete(preview);
  try {
    // 与交卷及订正共用同名锁。按固定顺序尝试，任一忙碌时立即退出，避免阻塞正在作答的页面。
    const locks = globalThis.navigator?.locks;
    const names = [STUDY, CURRENT_EXAM + '.finish',
      ...[...transfer.paperIds].sort().map(id => prefixes.papers + id + '.attempt')];
    const acquire = i => {
      if (!locks?.request || i === names.length) return commit(localStorage,transfer);
      // 以拒绝的 Promise 返回错误，兼容同步抛错时未及时释放锁的运行时。
      return locks.request(names[i], {ifAvailable:true}, async lock => {
        if (!lock) fail('其他标签页正在保存学习记录，请稍后重新预览。');
        return acquire(i + 1);
      });
    };
    await acquire(0);
  } catch (error) { storageFailure(error); }
  return {added:preview.added, skipped:preview.skipped};
}
