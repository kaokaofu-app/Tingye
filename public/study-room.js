import {readingSource} from './paper-tutor.mjs';

// 独立站点就绪后，发布工具才会同时启用入口和服务器跳转。
export const studyRoomEnabled = globalThis.document?.documentElement?.dataset.studyRoom !== 'pending';

// 只把学生主动带入的题目放入片段，单纯打开研习室不会把题目传到服务器日志。
export function studyRoomUrl(context = '') {
  return '/study-room/' + (context ? '#' + new URLSearchParams({context: context.slice(0, 4500)}) : '');
}

const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const subjects = {listening:'听力', reading:'阅读', writing:'写作', translation:'翻译'};

function questionText(prompt, options, answer, selected) {
  return [prompt, ...Object.entries(options || {}).map(([k,v]) => k + '. ' + v),
    '我的选择：' + (selected || '未答'), answer && '参考答案：' + answer].filter(Boolean).join('\n');
}

export function listeningContext(lesson, index, selected, title = lesson.title) {
  const q = lesson.questions[index];
  const options = Object.fromEntries(q.options.map((text,i) => [letters[i],text]));
  const evidence = (q.evidence || []).map(id => lesson.sentences.find(s => s.id === id))
    .filter(Boolean).map(s => s.en);
  return [title + ' · 听力第 ' + (index + 1) + ' 题',
    questionText(q.prompt, options, letters[q.answer], selected),
    evidence.length && '录音原句：\n' + evidence.join('\n')].filter(Boolean).join('\n\n');
}

export function paperContext(paper, title, part, number, selected, draft = '') {
  const header = title + ' · ' + subjects[part] + (number ? '第 ' + number + ' 题' : '');
  if (part === 'writing' || part === 'translation') {
    return [header, paper[part].prompt, draft && '我的作答：\n' + draft].filter(Boolean).join('\n\n');
  }
  const source = part === 'reading' && readingSource(paper, number, selected);
  const q = source?.question || paper[part].blocks?.flatMap(b => b.questions).find(row => row.n === number);
  if (!q) return header;
  const excerpts = source ? source.indexes.map(i => source.excerpts[i]?.text).filter(Boolean) : [];
  return [header, questionText(q.stem,q.options,q.key,selected),
    excerpts.length && '相关原文：\n' + excerpts.join('\n')].filter(Boolean).join('\n\n');
}
