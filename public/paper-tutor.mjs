export const draftLimit = 3000;
export const excerptLimit = 3;

const sentenceBreaker = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('en', { granularity: 'sentence' }) : null;
const tidy = text => text.replace(/\s+/g, ' ').trim();
function sentences(text) {
  const compact = tidy(text);
  if (sentenceBreaker) return Array.from(sentenceBreaker.segment(compact), part => part.segment.trim());
  return compact.split(/(?<=[.!?])\s+(?=[A-Z“"])/).filter(Boolean);
}
const stop = new Set(('a an and are as at be been being by can could do does did for from has have how in into is it its may of on or that the their them there these they this those to was what when where which who why will with would according author paragraph passage say says following learn about most think suggests').split(' '));

function words(value) {
  return new Set((value.toLowerCase().match(/[a-z]+/g) || [])
    .filter(word => word.length > 2 && !stop.has(word))
    .map(word => word.length > 5 ? word.replace(/(?:ing|ed|s)$/, '') : word));
}

function articleBody(text) {
  return text.replace(/^(?:Directions\s*[:：]|Questions\s+[_\d])[^\n]*(?:\n+|$)/gmi, '').trim();
}

function clozeExcerpt(article, number) {
  // Some transcriptions also bracket ordinary percentages. Only the real blank belongs here.
  const body = articleBody(article).replace(/〔(\d+)〕(?=\s*%)/g, '$1');
  const lines = sentences(body);
  const marked = new RegExp('(?:〔' + number + '〕|_+\\s*' + number + '\\s*_+|【' + number + '】)');
  const bare = new RegExp('(?<![\\w])' + number + '(?![\\w%])');
  let index = lines.findIndex(line => marked.test(line));
  if (index < 0) index = lines.findIndex(line => bare.test(line));
  if (index < 0) return [];
  const first = Math.max(0, index - (lines[index].length < 220 ? 1 : 0));
  const last = Math.min(lines.length, index + (lines[index].length < 140 ? 2 : 1));
  return [{ label: '第 ' + number + ' 空附近原句', text: lines.slice(first, last).join(' ') }];
}

function matchingExcerpts(article, correct, selected) {
  const markers = [...article.matchAll(/^([A-Z])(?:[)）.．][ \t\u3000]*|\u3000+)(?=\S)/gm)];
  const wanted = new Set([correct, selected]);
  return markers.flatMap((marker, index) => {
    if (!wanted.has(marker[1])) return [];
    const start = marker.index + marker[0].length;
    const end = markers[index + 1]?.index ?? article.length;
    return [{ label: marker[1] + ' 段', text: tidy(article.slice(start, end)) }];
  });
}

function passageChunks(article) {
  const paragraphs = articleBody(article).split(/\n\s*\n/).map(tidy).filter(Boolean);
  if (paragraphs.length > 1) return paragraphs.map((text, i) => ({label: '第 ' + (i + 1) + ' 段', text}));
  // Several PDFs lost their paragraph breaks. Keep consecutive complete sentences and label them as excerpts.
  const chunks = [];
  let current = '';
  for (const sentence of sentences(paragraphs[0] || '')) {
    if (current.length >= 270) { chunks.push(current); current = ''; }
    current = current ? current + ' ' + sentence : sentence;
  }
  if (current) chunks.push(current);
  return chunks.map((text, i) => ({label: '原文片段 ' + (i + 1), text}));
}

function suggestedExcerpts(excerpts, question) {
  const questionWords = words(question.stem);
  const answerWords = words(question.options[question.key]);
  const termSets = excerpts.map(e => words(e.text));
  const frequencies = new Map();
  for (const terms of termSets) for (const term of terms) frequencies.set(term, (frequencies.get(term) || 0) + 1);
  const scores = termSets.map((terms, index) => {
    let score = 0;
    for (const term of terms) {
      const weight = (questionWords.has(term) ? 2 : 0) + (answerWords.has(term) ? 1 : 0);
      score += weight * Math.log(1 + excerpts.length / frequencies.get(term));
    }
    return {index, score};
  }).sort((a, b) => b.score - a.score);
  const preferred = new Set();
  if (excerpts[0].label.startsWith('第 ')) {
    const ordinals = ['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
    const ref = question.stem.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|final) paragraph|\bparagraph\s+(\d+)\b/i);
    if (ref) {
      const word = ref[1]?.toLowerCase();
      const index = ref[2] ? Number(ref[2]) - 1 : ['last','final'].includes(word) ? excerpts.length - 1 : ordinals.indexOf(word);
      if (excerpts[index]) preferred.add(index);
    }
  }
  if (/\b(main (idea|point|purpose)|mainly|best title|overall)\b/i.test(question.stem)) {
    preferred.add(0);
    preferred.add(excerpts.length - 1);
  }
  preferred.add(scores[0].index);
  if (preferred.size === 1 && scores[1]?.score > 0 && scores[1].score > scores[0].score * 0.7) preferred.add(scores[1].index);
  return [...preferred].slice(0, excerptLimit).sort((a, b) => a - b);
}

// The browser previews these exact excerpts. The server independently resolves the same version from disk.
export function readingSource(paper, number, selected = '') {
  const field = paper.reading;
  if (!Number.isInteger(number) || number < 26 || number > 55) return null;
  const block = field?.blocks?.find(b => b.questions.some(q => q.n === number));
  const question = block?.questions.find(q => q.n === number);
  if (!question?.stem || !block.article || !question.key || !Object.hasOwn(question.options || {}, question.key)) return null;
  if (field.keys?.[number] && field.keys[number] !== question.key) return null;
  const choose = number >= 46;
  const excerpts = choose ? passageChunks(block.article) : number < 36
    ? clozeExcerpt(block.article, number) : matchingExcerpts(block.article, question.key, selected);
  if (!excerpts.length || (number >= 36 && !choose && !excerpts.some(e => e.label === question.key + ' 段'))) return null;
  const indexes = choose ? suggestedExcerpts(excerpts, question) : excerpts.map((_, i) => i);
  return {question, name:block.name, excerpts, choose, indexes};
}
