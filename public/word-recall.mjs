// 不做词干归并。原句中的 worked 和 work 在听写里是不同答案。
function typographic(text) {
  return String(text??'').normalize('NFKC').replace(/[’‘ʼ]/gu,"'").replace(/[‐‑]/gu,'-');
}
function comparable(text) {
  return typographic(text).trim().replace(/\s+/gu,' ').toLocaleLowerCase('en');
}
export function sameSpelling(input,term) {
  const expected=comparable(term);
  return Boolean(expected)&&comparable(input)===expected;
}

// 匹配后按片段渲染，不把原句或词库中的字符当作 HTML。多次出现要一并遮住。
// 先转义再拼正则，连字符和撇号连接的复合词不可被截成单独半个词。
export function recallParts(text,term) {
  const raw=typographic(text),key=typographic(term).trim();
  if(!raw||!key||key.length>120)return null;
  const literal=key.split(/\s+/u).map(part=>part.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('\\s+');
  const edge=String.raw`[\p{Script=Latin}\p{N}_]`;
  const re=new RegExp('(?<!'+edge+')(?<!'+edge+"['-])"+literal+'(?!'+edge+")(?!['-]"+edge+')','giu');
  const parts=raw.split(re);
  // 未出现原词（例如收藏后改写过的词根）时，不把整段原文当成提示或给出错误空格。
  return parts.length>1?parts:null;
}

export function recallClue(word){
  const meaning=String(word.meaning??'').trim();
  const hidden=recallParts(meaning,word.term);
  const clue=hidden?hidden.join('____'):meaning;
  return clue.replace(/[\s_.,，。:：=()（）]/gu,'')?clue:'凭记忆拼写，或先听原句。';
}
