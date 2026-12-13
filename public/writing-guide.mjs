// 以本卷题面为准，未来的卷若未给出区间，只显示实写词数，不推断评分规则。
export function writingGuide(prompt) {
  const match = typeof prompt === 'string' &&
    prompt.match(/\bat least\s+(\d{1,4})\s+words\s+(?:but|and)\s+no more than\s+(\d{1,4})\s+words\b/i);
  if (!match || !(Number(match[1]) > 0 && Number(match[2]) >= Number(match[1]))) return null;
  const first = prompt.match(/begins with the sentence\s+["“]([^"”]+)["”]/i)?.[1]?.trim() || '';
  return {min:Number(match[1]), max:Number(match[2]), first,
    omitFirst:Boolean(first && /\bnot including the sentence given\b/i.test(prompt))};
}

const tokens = text => String(text || '').match(/[a-z]+(?:['’-][a-z]+)*/gi) ?? [];
export const englishWords = text => tokens(text).length;
const normal = value => value.toLowerCase().replaceAll('’',"'");

// 只在题面明示首句另计，并且考生真的抄全了指定首句时扣除。漏写、改写都保留实际词数。
export function writtenStats(text,guide) {
  const words = tokens(text), prescribed = tokens(guide?.first);
  const startsWithPrompt = prescribed.length > 0 && prescribed.every((w,i) => words[i] && normal(words[i]) === normal(w));
  const excluded = startsWithPrompt && guide?.omitFirst ? prescribed.length : 0;
  return {count:words.length-excluded, excluded, startsWithPrompt};
}

export function writingCount(text,guide) {
  const {count,excluded} = writtenStats(text,guide);
  const label = count+' 词';
  if (!guide) return label;
  const gap = !count ? '' : count < guide.min ? ' · 还差 '+(guide.min-count)+' 词'
    : count > guide.max ? ' · 超出 '+(count-guide.max)+' 词' : ' · 词数合适';
  return label+' / '+guide.min+'–'+guide.max+gap+(excluded ? '（已扣首句）' : guide.omitFirst ? '（首句另计）' : '');
}
