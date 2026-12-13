import type {BankQuestion,ExamBank,ExamMeta,QuestionExplain} from "./bank";
import {label, matchesRecording, paperAttempt} from "../../public/paper-attempt.js";
import {allowEdit} from './practice-lock';

type PrintedRow={
  n:number;stem:string;options:Record<string,string>;key:string;
  instructions?:string;material?:BankQuestion['material'];
};
type PrintedPart={
  keys?:Record<number,string>;
  options?:Record<number,Record<string,string>>;
  explain?:Record<number,QuestionExplain>;
};
type SubjectText={prompt:string;correction?:string;answerPage?:number;answerHeading?:string};
export type Paper={
  id:string;level:4|6;year:number;month:number;set:number;
  writing:SubjectText;translation:SubjectText;
  reading:PrintedPart&{blocks:{article:string;questions:PrintedRow[];instructions?:string}[]};
  listening:PrintedPart&{materialPaper?:string;blocks?:{name:string;questions:PrintedRow[]}[]};
};
type Recording={
  id:string;
  audio:{src:string};
  sentences:{id:string|number;en:string}[];
  questions:{options:string[];answer:number;section?:string;instructions?:string;material?:BankQuestion['material']}[];
  exam?:{sections?:{name:string;startQuestion:number;endQuestion:number}[]};
};
export type Desk=ReturnType<typeof preparePaper>;
export type Attempt=Desk['attempt'];

// 同一考期可能互换套号和选项。出题、判分和精听统一使用听页已核对的印本。
export function preparePaper(paper:Paper,recording:Recording|null) {
  const questions:BankQuestion[]=[];
  const passages:ExamBank["passages"]={};
  const groups=paper.reading.blocks;
  for(const group of groups){
    const first=group.questions[0].n;
    const passage=first===26?'cloze':first===36?'matching':first===46?'passage1':'passage2';
    const kind=first===26?'cloze':first===36?'matching':'mcq';
    for(const q of group.questions){
      questions.push({no:q.n,part:'reading',kind,passage,stem:q.stem,options:q.options,answer:q.key,
        instructions:q.n===first?group.instructions:undefined});
    }
    if(passage==='cloze'){
      const text=group.article.replace(/(?:_+\s*(\d{2})\s*_+|〔(\d{2})〕)/g,(_,a,b)=>'__'+(a||b)+'__');
      passages.cloze={kind:'cloze',text,blanks:group.questions.map(q=>q.n),wordBank:group.questions[0].options};
    }else if(passage==='matching'){
      // 部分六级长篇超过 P 段，不能把 Q、R 拼进前一段。
      const letters=Object.keys(group.questions[0].options).sort();
      const parts=group.article.split(/^\s*\[?([A-Z])(?:[)\].]\s*|\u3000)/gm);
      const paragraphs=Object.fromEntries(letters.map(l=>[l,'']));
      for(let i=1;i<parts.length;i+=2)paragraphs[parts[i]]=parts[i+1].trim();
      const complete=parts.length===2*letters.length+1&&letters.every((l,i)=>parts[2*i+1]===l&&paragraphs[l]);
      passages.matching={kind:'matching',letters,paragraphs,raw:complete?parts[0].trim():group.article,whole:!complete};
    }else passages[passage]={kind:'passage',text:group.article};
  }
  let listening:Omit<BankQuestion,'part'|'kind'>[]=[];
  // 原声和题面必须逐题一致。音频映射若过期，也不能用另一套选项覆盖已保存的答案。
  if(!matchesRecording(paper,recording))recording=null;
  if(recording){
    listening=recording.questions.map((q,i)=>({no:i+1,stem:'',options:Object.fromEntries(q.options.map((v,j)=>['ABCD'[j],v])),answer:'ABCD'[q.answer],groupNote:q.section??recording.exam?.sections?.find(s=>s.startQuestion<=i+1&&s.endQuestion>=i+1)?.name,instructions:q.instructions,material:q.material}));
  }else for(const g of paper.listening.blocks||[]){
    for(const q of g.questions)listening.push({no:q.n,stem:'',options:q.options,answer:q.key,groupNote:g.name,instructions:q.instructions,material:q.material});
  }
  questions.unshift(...listening.map<BankQuestion>(q=>({...q,part:'listening',kind:'mcq'})));
  const meta:ExamMeta={id:paper.id,level:paper.level===4?'cet4':'cet6',title:label(paper).split(' · ')[0]+' · 第'+['','一','二','三'][paper.set]+'套',
    hasAudio:Boolean(recording),readingOnly:false,year:paper.year,month:paper.month,set:String(paper.set)};
  const bank:ExamBank={...meta,questions,passages};
  const keys=Object.fromEntries(listening.map(q=>[q.no,q.answer]));
  const explain={...paper.reading.explain};
  for(const q of listening){
    const source=paper.listening.options?.[q.no];
    if(paper.listening.keys?.[q.no]===q.answer&&source&&Object.entries(q.options).every(([k,v])=>source[k]===v)&&paper.listening.explain?.[q.no])
      explain[q.no]=paper.listening.explain[q.no];
  }
  const attempt=paperAttempt({...paper,listening:{...paper.listening,keys}},allowEdit);
  const link=(part:string,n:number|undefined|null,action:string)=>'/?paperAction='+action+'&paperId='+encodeURIComponent(paper.id)+'#papers/'+paper.id+'/'+part+(n?'/'+n:'');
  return {paper,recording,meta,bank,attempt,link,
    extra:{writing:{directions:paper.writing.prompt},translation:{text:paper.translation.prompt},explain}};
}

export async function loadPaper(id:string){
  if(!/^cet[46]-\d{4}-\d{2}-[123]$/.test(id))throw Error('试卷地址无效');
  // 一次取齐卷面和经核对的听力题。旧版服务没有紧凑视图，保留原先的分步载入作为兼容路径。
  const {recording:compact,...paper}:Paper&{recording?:Recording|null}=await fetchJson('/api/papers/'+id+'?view=practice',15000);
  if(paper?.id!==id||!validPrint(paper))
    throw Error('试卷数据不完整');
  let recording=compact??null;
  if(paper.listening.materialPaper&&compact===undefined){
    // 纸面与听力的选项、答案均已在收录时配对。音频服务中断时仍可打开卷面和已交的答卷。
    try{
      recording=await fetchJson('/api/library/'+paper.listening.materialPaper+'-full',10000);
    }catch{ /* 网络中断时保留本卷题目，并由页面提供重试。 */ }
  }
  return preparePaper(paper,recording);
}

function validPrint(paper:Paper){
  if(!paper.listening||!Array.isArray(paper.reading?.blocks)||paper.reading.blocks.length!==4||
    typeof paper.writing?.prompt!=='string'||typeof paper.translation?.prompt!=='string')return false;
  // 使用逐题答案核对判卷索引，避免部分卷面载入失败时误以缺题后的分母交卷。
  const consistent=(q:PrintedRow,n:number,part:PrintedPart)=>q?.n===n&&q.key===part.keys?.[n]&&
    typeof q.options?.[q.key]==='string'&&Object.values(q.options).every(text=>typeof text==='string');
  const starts=[26,36,46,51];
  if(!paper.reading.blocks.every((block,i)=>typeof block?.article==='string'&&Array.isArray(block.questions)&&
    block.questions.length===(i<2?10:5)&&block.questions.every((q,j)=>consistent(q,starts[i]+j,paper.reading))))return false;
  const printed=paper.listening.blocks?.flatMap(block=>block.questions)??[];
  return paper.listening.materialPaper?
    /^cet[46]-\d{4}-\d{2}-[123]$/.test(paper.listening.materialPaper)&&printed.length===25&&printed.every((q,i)=>consistent(q,i+1,paper.listening)):
    !printed.length&&!Object.keys(paper.listening.keys||{}).length;
}

async function fetchJson(path:string,ms:number){
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),ms);
  try{
    const r=await fetch(path,{signal:controller.signal});
    if(!r.ok)throw Error();
    return await r.json();
  }catch{
    throw Error(controller.signal.aborted?'网络响应超时':'暂时无法读取试卷');
  }finally{clearTimeout(timer);}
}
