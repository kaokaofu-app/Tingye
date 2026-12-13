import { realpath as resolveFile } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import {sectionStarts,materialWindows} from '../public/exam-sections.mjs';
import { arrangeLesson } from './question-layout.mjs';

const AUDIO_TYPES = new Set(['.mp3', '.m4a', '.aac', '.wav', '.ogg', '.oga', '.opus', '.flac', '.webm']);
const realpath = promisify(resolveFile);
const filled = value => typeof value === 'string' && value.trim().length > 0;
const validId = value => (filled(value) && value.length <= 160) || Number.isSafeInteger(value);

// Resolve symlinks as well as the path itself before exposing a local file.
export async function existingFileUnder(directory, parts) {
  if (!parts.length || parts.some(part => !part || part.startsWith('.') || /[\\/:\x00-\x1f]/.test(part))) return null;
  try {
    const [base, target] = await Promise.all([
      realpath(directory),
      realpath(path.join(directory, ...parts))
    ]);
    const relative = path.relative(base, target);
    if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) return null;
    const info = await stat(target);
    // 同名、同大小的热更新也要使压缩缓存失效。原地改写和原子替换分别反映在时间与 inode 上。
    return info.isFile() ? { file: target, size: info.size,
      version: [info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':') } : null;
  } catch {
    return null;
  }
}

function validLesson(lesson, isPublic) {
  const { sentences, questions, source, audio } = lesson ?? {};
  if (!validId(lesson?.id) || !filled(lesson.title) || !filled(source?.name) || !filled(source.rights)
    || !/^https?:\/\//i.test(source.url) || typeof source.public !== 'boolean' || (isPublic && !source.public)
    || !filled(audio?.src) || !Number.isFinite(audio.duration) || audio.duration <= 0
    || !Array.isArray(sentences) || !sentences.length || !Array.isArray(questions) || !questions.length) return false;

  const sentenceIds = new Map();
  let prev = -1;
  for (const s of sentences) {
    if (!validId(s?.id) || sentenceIds.has(String(s.id)) || !filled(s.en) || (s.zh != null && typeof s.zh !== 'string')
      || !Number.isFinite(s.start) || !Number.isFinite(s.end) || s.start < 0 || s.start < prev
      || s.end <= s.start || s.end > audio.duration + 0.20) return false;
    sentenceIds.set(String(s.id),s.id);
    prev = s.start;
  }
  const questionIds = new Set();
  for (const q of questions) {
    if (!validId(q?.id) || questionIds.has(String(q.id)) || !filled(q.prompt) || !Array.isArray(q.options)
      || q.options.length < 2 || q.options.length > 12 || !q.options.every(filled)
      || !Number.isInteger(q.answer) || q.answer < 0 || q.answer >= q.options.length
      || !Array.isArray(q.evidence) || !q.evidence.length || !q.evidence.every(id => sentenceIds.has(String(id)))
      || !filled(q.explanation)) return false;
    // 导入的数字和文本编号可能混用。统一保留原句实际的 ID，方便播放器、批改和讲题精确匹配。
    q.evidence=q.evidence.map(id=>sentenceIds.get(String(id)));
    questionIds.add(String(q.id));
  }
  return true;
}

async function entries(directory) {
  try {
    return (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function scanCollection(directory, pathPrefix, books, assets, isPublic) {
  for (const group of await entries(directory)) {
    if (!group.isDirectory() || group.name.startsWith('.')) continue;
    for (const entry of await entries(path.join(directory, group.name))) {
      if (!entry.isFile() || entry.name.startsWith('.') || !entry.name.endsWith('.json')) continue;
      const metadata = await existingFileUnder(directory, [group.name, entry.name]);
      if (!metadata || metadata.size > 2_000_000) continue;
      try {
        const raw = await readFile(metadata.file, 'utf8');
        const lesson = JSON.parse(raw.replace(/^\uFEFF/, ''));
        if (!validLesson(lesson, isPublic) || books.some(item => String(item.id) === String(lesson.id))) continue;
        const audioPath = '/' + lesson.audio.src.replace(/^\/+/, '');
        const groupPrefix = pathPrefix + '/' + group.name + '/';
        if (!audioPath.startsWith(groupPrefix) || !AUDIO_TYPES.has(path.extname(audioPath).toLowerCase())) continue;
        const audio = await existingFileUnder(directory, audioPath.slice(pathPrefix.length + 1).split('/'));
        if (!audio?.size) continue;
        lesson.audio.src = audioPath;
        arrangeLesson(lesson);
        books.push(lesson);
        assets.set(groupPrefix + entry.name, metadata);
        assets.set(audioPath, audio);
      } catch {
        // A malformed or partially copied lesson must not prevent the other groups from opening.
      }
    }
  }
}

export function createCatalog(projectRoot, immutable = false) {
  const cache = new Map();
  return async function catalog(includePrivate) {
    const previous = cache.get(includePrivate);
    if (previous && Date.now() < previous.until) return previous.value;
    const value = (async () => {
      const lessons = [];
      const assets = new Map();
      await scanCollection(path.join(projectRoot, 'public', 'content'), '/content', lessons, assets, true);
      if (includePrivate) {
        await scanCollection(path.join(projectRoot, 'private-content'), '/private-content', lessons, assets, false);
      }
      const byId = new Map(lessons.map(lesson => [String(lesson.id), lesson]));
      const summary = lessons.map(lessonSummary);
      // 聚合索引保留历史作答所用的题号和分组，逐词时间、原文与解析走单课接口。
      const study = lessons.map((lesson, i) => ({
        ...summary[i], parentPaperId: lesson.parentPaperId,
        sectionStarts: Array.isArray(lesson.exam?.sections) ? sectionStarts(lesson) : undefined,
        // 目录按分钟筛材料只需要这些真实边界，不预先下载原文、波形或音频。
        windows: lesson.exam ? materialWindows(lesson) : undefined,
        questions: lesson.questions.map(({id, prompt, answer, options, instructions, paperNumber, originalNumber, material}) =>
          ({id, prompt, answer, options, instructions, paperNumber, originalNumber, material})),
      }));
      // 目录回访只需核对题号和答案。所有浏览器下载同一份小索引，不向服务端透露错题编号。
      let grading,timing,corpus;
      return {
        lessons, assets, byId, summary, study,
        // 检索词只留在浏览器。所有人按需读取同一份原文，排除重叠短课、报幕和选择题提示。
        get corpus(){
          return corpus??=lessons.filter(l=>!l.parentPaperId||!byId.has(String(l.parentPaperId))).map(l=>{
            const parts=l.exam?materialWindows(l):[];
            const rows=[];
            for(let i=0;i<l.sentences.length;i++){
              const line=l.sentences[i],part=parts.find(p=>p.first<=i&&p.last>=i);
              if(parts.length&&!part)continue;
              const en=line.en.trim();
              if(/^((?:questions?\s+(?:\d|one\b|two\b))|(?:news report|passage|conversation|lecture)\s+(?:[\da-z]+)\s*[.:]?\s*$|(?:section|part)\s+[a-z0-9]+\b)/i.test(en))continue;
              if(l.questions.some(q=>q.promptAudio&&q.promptAudio.start<line.end-.04&&q.promptAudio.end>line.start+.04))continue;
              rows.push([line.id,line.start,line.end,en,part?.from??0]);
            }
            return {id:l.id,title:l.title,level:l.level,src:l.audio.src,rows};
          });
        },
        // 仅在另一窗口正在模考时读取，不为识别考试状态下载任何答案、题干或音频。
        get timing(){
          return timing ??= lessons.filter(l=>l.exam).map(({id,exam,audio,questions})=>({
            id,exam:{minutes:exam.minutes},audio:{duration:audio.duration},
            questions:questions.map(q=>({optionCount:q.options.length}))
          }));
        },
        get grading() {
          return grading ??= lessons.map(({id, parentPaperId, questions}) => ({
            // 列出选项数就能校验旧记录，回访目录无需打包题干和全部选项。
            id, parentPaperId, questions: questions.map(({id, answer, options}) => ({id, answer, optionCount:options.length}))
          }));
        }
      };
    })();
    // 扫描完成后才开始计算本机热更新间隔，慢磁盘上的并发请求也只触发一次扫描。
    const entry = {until: Infinity, value};
    cache.set(includePrivate, entry);
    try {
      const catalog = await value;
      if (!immutable) entry.until = Date.now() + 1500;
      return catalog;
    } catch (error) {
      cache.delete(includePrivate);
      throw error;
    }
  };
}

function lessonSummary(lesson) {
  const { id, title, subtitle, collection, type, level, exam, source, audio, questions, sentences } = lesson;
  const peaks = Array.isArray(audio.peaks) ? audio.peaks : [];
  const bins = Math.min(96, peaks.length);
  const preview = Array.from({length: bins}, (_, i) => {
    const begin = Math.floor(i * peaks.length / bins), end = Math.floor((i + 1) * peaks.length / bins);
    let max = 0;
    for (let j = begin; j < end; j++) if (Number.isFinite(peaks[j])) max = Math.max(max, peaks[j]);
    return Math.round(Math.min(1, max) * 1000) / 1000;
  });
  return { id, title, subtitle, collection, type, level, exam,
    source: {name: source.name, url: source.url, public: source.public, rights: source.rights, note: source.note},
    audio: {src: audio.src, duration: audio.duration, peaks: preview},
    questionCount: questions.length, sentenceCount: sentences.length };
}
