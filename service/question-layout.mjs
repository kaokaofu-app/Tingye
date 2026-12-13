import {restorePromptCues} from './prompt-cues.mjs';
import {locateAnswers} from './answer-pages.mjs';

// 仅识别紧随选项、指向下一题的卷面说明，保留选项中自然出现的 "based on" 等英文。
function separateListeningRows(rows, paperId, indexedOptions) {
  for (let i = 0; i + 1 < rows.length; i++) {
    const row = rows[i], next = rows[i + 1];
    const key = Array.isArray(row.options) ? 3 : 'D';
    const original = row.options?.[key];
    if (typeof original !== 'string') continue;
    const marker = /(?<=[.!?])\s+(Questions?\s+(\d+)\s*(?:(?:to|and|[-–—])\s*\d+)?(?:\s+(?:are|is)\s+based\s+on\b[^.]*\.)?|Section\s+[ABC]\s+Directions\s*:\s*In this section\b[\s\S]+)$/i.exec(original);
    if (!marker) continue;
    if (marker[2] && Number(marker[2]) !== (next.n ?? next.paperNumber ?? i + 2)) continue;
    let instruction = marker[1];
    // 这份印本的导入文本只剩题号。根据随卷 PDF 恢复完整题组提示。
    if (paperId === 'cet4-2025-12-2' && /^Questions \d+ (and|to) \d+$/.test(instruction)) {
      const material = {3:'news report',5:'news report',12:'conversation',19:'passage',22:'passage'}[marker[2]];
      if (material) instruction += ' are based on the ' + material + ' you have just heard.';
    }
    next.instructions = instruction;
    row.options[key] = original.slice(0, marker.index);
    if (indexedOptions?.[row.n]?.[key] === original) indexedOptions[row.n][key] = row.options[key];
  }
}

export function arrangeLesson(lesson) {
  separateListeningRows(lesson.questions, String(lesson.id).replace(/-full$/, ''));
  if (lesson.exam?.sections) {
    assignMaterials(lesson.questions, lesson.level, lesson.exam.sections.map(s => s.startQuestion), lesson.sentences);
    restorePromptCues(lesson);
  }
}

const cetLayouts = {
  4: {sections:[1,8,16], starts:[1,3,5,8,12,16,19,22], kinds:['新闻','新闻','新闻','对话','对话','短文','短文','短文']},
  6: {sections:[1,9,16], starts:[1,5,9,12,16,19,22], kinds:['对话','对话','短文','短文','讲座','讲座','讲座']}
};

function assignMaterials(questions, level, sectionStarts, transcript = []) {
  const layout = cetLayouts[Number(String(level).replace(/^CET-/i, ''))];
  if (!layout || questions.length !== 25 || sectionStarts.join(',') !== layout.sections.join(',')) return;
  const rangePattern = /\bquestions?\s+(\d+)\s*(?:to|and|[-–—])\s*(\d+)\s+are\s+based\s+on\b/i;
  const ranges = [...transcript.map(s => s.en), ...questions.map(q => q.instructions)].flatMap(line => {
    const match = typeof line === 'string' && rangePattern.exec(line);
    return match ? [[Number(match[1]), Number(match[2])]] : [];
  });
  const expected = layout.starts.map((from, i) => [from, (layout.starts[i+1] ?? 26) - 1]);
  // 册页或听力原文若标出了不同题号，优先显示该卷已确认的题组。
  const standard = ranges.every(([a,b]) => expected.some(([from,to]) => a === from && b === to));
  const groups = standard ? expected : [...new Map(ranges.map(r => [r.join(','), r])).values()]
    .filter(([from,to]) => from >= 1 && from <= to && to <= questions.length).sort((a,b) => a[0]-b[0]);
  for (const [i, [from,to]] of groups.entries()) {
    for (let n=from; n<=to; n++) questions[n-1].material = {number:i+1, from, to, kind:standard ? layout.kinds[i] : ''};
  }
}

// 只有核对过的卷号、原件和旧文本同时吻合才更正。原始归档保持只读，其他版次不套用勘误。
function correctPrintedWriting({id,pdf,writing}) {
  if (typeof writing?.prompt !== 'string') return;
  // 这三份扫描件把作文印在封底，第一页是空白封面。
  const covers={
    'cet6-2025-06-1':['86a2bcf81d6f48ffb663c94a0ca2058db98f4108',14],
    'cet6-2025-06-2':['8c8fa29bd21904e05ca8fd56e6794b71b42b232f',14],
    'cet6-2025-06-3':['3915e58256521c5c8958142d9eb213189b5cb16c',10]
  };
  if (Object.hasOwn(covers,id) && writing.page===1 && pdf==='/paper-files/'+covers[id][0]+'.pdf'){
    writing.page=covers[id][1];
  }
  if ((id === 'cet4-2022-06-1' && pdf === '/paper-files/06ca635d7b453c975be92489d0faf70a226e815f.pdf') ||
      (id === 'cet4-2021-12-2' && pdf === '/paper-files/0b39a42706b33160ac4fdda023cd09a8224fb7be.pdf')) {
    writing.prompt = writing.prompt.replace('at least 12 words but no more than 18 words',
      'at least 120 words but no more than 180 words');
  }
  // 不同题库的第二、三套编号并不一致，此处按站内 PDF 封面和对应解析核定。
  if (id === 'cet4-2024-06-2' && pdf === '/paper-files/1ec8be3d8d31388c6016fe46b7ff7cc946477603.pdf' &&
      writing.prompt.includes('university canteens')) {
    writing.prompt=writing.prompt.replace('university canteens','university sports facilities');
    writing.correction='本卷按印刷原题校正为体育设施。旧版食堂题的答卷仍保留。';
  }
  if (id === 'cet4-2024-06-3' && pdf === '/paper-files/0f1e359a942e604aae6cff44f8f878d5643ac0ad.pdf' &&
      writing.prompt.includes('university sports facilities')) {
    writing.prompt=writing.prompt.replace('university sports facilities','university canteens');
    writing.correction='本卷按印刷原题校正为食堂。旧版体育设施题的答卷仍保留。';
  }
  // 同一 PDF 收录三套写译。第一页是数字技能，第 13 页才是互信合作。
  if (id === 'cet6-2022-09-1' && pdf === '/paper-files/c4fe128c6fbf17f35ce07727dfe8d9714ad8014e.pdf' &&
      writing.page === 1 && writing.prompt.includes('mutual trust and openness')) {
    writing.prompt = writing.prompt.replace('3 0 minutes', '30 minutes')
      .replace('" It is now widely accepted that mutual trust and openness is the key to promoting cooperation. "',
        '"Nowadays more and more students are becoming increasingly aware of the importance of developing digital skills."');
    writing.correction='本卷按印刷原题校正为数字技能。旧版互信合作题的答卷仍保留。';
  }
}

export function arrangePaper(paper) {
  correctPrintedWriting(paper);
  locateAnswers(paper);
  const blocks = paper.listening?.blocks || [];
  const rows = blocks.flatMap(b => b.questions);
  separateListeningRows(rows, paper.id, paper.listening?.options);
  if (rows.every((row, index) => row.n === index+1)) {
    assignMaterials(rows, paper.level, blocks.map(block => block.questions[0]?.n));
  }
  for (const block of paper.reading?.blocks || []) {
    const paragraphs = block.article?.split(/\n\s*\n/);
    if (!paragraphs || paragraphs.length < 2) continue;
    const prefix = [];
    while (paragraphs.length > 1 && /^(?:Directions\s*:|Questions?\s+\d+\s+(?:to|and|[-–—])\s*\d+\s+(?:are|is) based on\b)/i.test(paragraphs[0])) {
      prefix.push(paragraphs.shift());
    }
    if (prefix.length) {
      block.instructions = prefix.join('\n\n');
      block.article = paragraphs.join('\n\n');
    }
  }
  return paper;
}
