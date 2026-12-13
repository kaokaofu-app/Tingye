// 搜索规则也供原声目录使用。把「六月」等同于 06，保留无法识别的文字，避免错误命中整库。
export const setName = n => '第'+['','一','二','三'][n]+'套';
const chinese = ['','一','二','三','四','五','六','七','八','九','十','十一','十二'];
export function examTerms(input) {
  return String(input).normalize('NFKC').toLowerCase()
    // 仅在紧跟考级时消去全称的前缀，不能误删待查题干中单独出现的“英语”。
    .replace(/(?:大学\s*)?英语\s*(?=(?:四六\s*级|[四六46]\s*级|cet\s*-?\s*[46]))/g,' ')
    .replace(/(?:历年|历届)?\s*(?:真题(?:试卷)?|套卷|试卷)|四六\s*级/g,' ')
    .replace(/cet\s*-?\s*([46])|([四六46])\s*级/g,(_,a,b)=>['4','四'].includes(a||b)?' 四级 ':' 六级 ')
    // 只有后缀明确是年份时才补世纪，避免把 Q24、价格或英文题干里的独立数字改成年份。
    .replace(/(^|[^\d])(\d\d)\s*年/g,(_,prefix,yy)=>prefix+'20'+yy+'年')
    .replace(/(十二|十一|十|[一二三四五六七八九])\s*月/g,(_,v)=>' '+chinese.indexOf(v)+' ')
    .replace(/第?\s*([123一二三])\s*套/g,(_,v)=>' '+setName(Number(v)||chinese.indexOf(v))+' ')
    .replace(/(不含|没有|不带|无|含|有|带)?\s*(?:听力(?:录音|音频)?|原声|录音)/g,
      (_,flag)=>['没有','无','不带','不含'].includes(flag)?' 无听力 ':flag?' 含听力 ':' 听力 ')
    .replace(/(20\d\d)|([四六]级)/g,' $& ')
    .replace(/[年月.。·/,\s_、-]+/g,' ').trim().split(' ').filter(Boolean);
}
export function paperMatches(row,terms) {
  const fields=[String(row.year),String(row.month),String(row.month).padStart(2,'0'),
    row.level===4?'四级':'六级',setName(row.set),row.hasListening===true?'含听力':row.hasListening===false?'无听力':''];
  return terms.every(term=>{
    // “无听力”同样包含“听力”二字。必须比较原声标记，不能靠标题做子串搜索。
    if(term==='听力'||term==='含听力')return row.hasListening===true;
    if(term==='无听力')return row.hasListening===false;
    return /^\d+$/.test(term)?fields.includes(term):fields.some(v=>v.includes(term));
  });
}
let loading,outline;
export function reviewOutline() {
  if(!outline)outline=fetch('/api/papers/review',{signal:AbortSignal.timeout(15000)}).then(async response=>{
    if(!response.ok)throw Error('暂时无法读取题型索引。');
    const data=await response.json();
    if(!data || Array.isArray(data) || typeof data!=='object')throw Error('题型索引格式异常。');
    return data;
  }).catch(error=>{outline=null;throw error;});
  return outline;
}
export function listPapers() {
  if (!loading) {
    loading = fetch('/api/papers',{signal:AbortSignal.timeout(15000)}).then(async r=>{
      if(!r.ok)throw Error('真题目录暂时无法加载');
      const rows=await r.json();
      if(!Array.isArray(rows))throw Error('目录格式有误');
      return rows;
    }).catch(error=>{loading=null;throw error;});
  }
  return loading;
}

// 从同一场的共享录音回到原卷时，必须根据 material 对应，不能假定套号与录音一一匹配。
export function paperSource(paper) {
  return paper.hasListening===false?'':(paper.material || paper.id)+'-full';
}
export function paperDetail(stats) {
  if (!stats || stats.status==='new') return '';
  if (stats.status==='submitted') return '答对 '+stats.right+' / '+stats.total;
  if (!stats.answered && (stats.writing || stats.translation)) return [stats.writing?'写作':'',stats.translation?'翻译':''].filter(Boolean).join('、')+'有草稿';
  return '已答 '+stats.answered+' / '+stats.total;
}
