import {examTerms,paperMatches,setName} from './catalog.mjs';
export {materialStart,materialWindows} from './exam-sections.mjs';
export const materialTypes=['新闻','对话','短文','讲座'];
const normal=value=>String(value||'').normalize('NFKC').toLowerCase();
function titleOf(l) {
  if(!l.exam)return l.title;
  const {year,month,set}=l.exam;
  if(!Number(year)||!Number(month)||![1,2,3].includes(Number(set)))return l.title;
  return year+' 年 '+month+' 月 · '+(l.level==='CET-6'?'六级':'四级')+setName(set);
}
function byDate(a,b){
  return (Number(b.exam?.year)||0)-(Number(a.exam?.year)||0)||
    (Number(b.exam?.month)||0)-(Number(a.exam?.month)||0)||
    normal(a.level).localeCompare(normal(b.level))||
    (Number(a.exam?.set)||0)-(Number(b.exam?.set)||0);
}
export function listeningResults(library,{search='',group='',type='',material=''}={}) {
  const raw=normal(search);
  const questionNumbers=new Set();
  const tokens=examTerms(raw.replace(/第\s*(\d+)\s*题|\bq(?:uestion)?\.?\s*(\d+)\b/g,(_,a,b)=>{
    questionNumbers.add(Number(a||b));return ' ';
  }));
  // 原声目录每一项都有录音。限定词只筛选资源属性，不要求题名也写出“听力”。
  if(tokens.includes('无听力'))return [];
  const terms=tokens.filter(t=>t!=='听力'&&t!=='含听力');
  const [target]=questionNumbers;
  if(questionNumbers.size>1||target!==undefined&&(!Number.isSafeInteger(target)||target<1))return [];
  // “6 月”不能命中 CET-6 或 2026。日期、级别、套号按考卷字段精确比较，
  // 英文题干中的数字仍可搜，例如 “since 2018” 和 “$1,000”。
  const dateQuery=!terms.some(t=>/[a-z]/.test(t))||/\d\s*[年月]|20\d\d[./,\s_-]+\d/.test(raw);
  const field=t=>/^(?:[四六]级|第[一二三]套)$/.test(t)||dateQuery&&/^(?:\d{1,2}|20\d{2})$/.test(t);
  const fields=terms.filter(field),keywords=terms.filter(t=>!field(t));
  const exams=new Map(library.filter(l=>l.exam).map(l=>[l.id,l.exam]));
  const rows=[];
  for(const l of [...library].sort(byDate)){
    if((group&&l.collection!==group)||(type&&l.type!==type))continue;
    const exam=l.exam||exams.get(l.parentPaperId);
    if(fields.length&&(!exam||!paperMatches({...exam,level:l.level==='CET-6'?6:4},fields)))continue;
    const title=titleOf(l);
    const basic=normal([title,l.title,l.subtitle,l.collection,l.type,l.level,l.source?.name].join(' '));
    const missing=keywords.filter(t=>!basic.includes(t));
    if(!target&&!material&&!missing.length){rows.push({l,title});continue;}
    const included=new Set();
    for(const [index,q] of l.questions.entries()){
      if(target&&Number(q.paperNumber??q.originalNumber??index+1)!==target)continue;
      const kind=q.material?.kind;
      if(material&&kind!==material)continue;
      if(!missing.every(t=>normal(q.prompt).includes(t)||kind===t))continue;
      // 每个材料在专项中只出现一次。按题干搜索时仍会定位到命中的题目。
      const from=q.material?.from??index+1;
      if(included.has(from))continue;
      included.add(from);
      rows.push({l,title,index,material:q.material,prompt:target||missing.length?q.prompt:''});
    }
  }
  return rows;
}
