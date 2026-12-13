import {paperSource} from './catalog.mjs';

// 一个生词可以有很多出处。一句里即使收藏了好几个词，也只读一次。
export function sentenceQueues({saved,library,errors=[],issues=[],papers=[]}){
  const source=new Map(library.map(l=>[l.id,l]));
  const sets={pins:[],words:[],errors:[],notes:[]};
  const validTime=t=>Number.isSafeInteger(t)?t:0;
  const wordLines=new Map(),questions=new Map();
  for(const [id,row] of Object.entries(saved.lessons||{})){
    const lesson=source.get(id);
    if(!lesson)continue;
    for(const [line,at] of Object.entries(row?.pins||{})){
      if(validTime(at)>0)sets.pins.push({lesson,line,at});
    }
    for(const [line,note] of Object.entries(row?.notes||{})){
      if(typeof note==='string'&&note.trim())sets.notes.push({lesson,line,note});
    }
  }
  for(const word of Object.values(saved.words||{})){
    const lesson=source.get(word?.lessonId);
    if(!lesson||word?.lineId==null||word.lineId===''||typeof word.term!=='string')continue;
    const line=String(word.lineId),key=JSON.stringify([lesson.id,line]);
    const row=wordLines.get(key)||{lesson,line,at:0,terms:[]};
    row.at=Math.max(row.at,validTime(word.at));
    row.terms.push(word.term);
    wordLines.set(key,row);
  }
  sets.words=[...wordLines.values()];
  // 保留两份原始成绩，随身听按同一录音和题号去重。只从核对过的题目里取依据。
  function enqueue(lesson,i,at){
    const q=lesson?.questions?.[i];
    if(!q||!Number.isInteger(i)||i<0)return;
    const number=q.paperNumber??q.originalNumber??i+1;
    const key=JSON.stringify([lesson.parentPaperId||lesson.id,q.id]);
    const previous=questions.get(key);
    if(!previous||previous.at<validTime(at))questions.set(key,{lesson,q:i,qid:q.id,number,at:validTime(at)});
  }
  for(const row of errors)if(!row.done)enqueue(source.get(row.l?.id),row.i,row.a?.at);
  const paperMap=new Map(papers.map(p=>[p.id,paperSource(p)]));
  for(const row of issues){
    if(!row.done&&row.part==='listening'&&Number.isInteger(row.n)&&row.n>=1&&row.n<=25){
      enqueue(source.get(paperMap.get(row.paper)),row.n-1,row.at);
    }
  }
  sets.errors=[...questions.values()];
  for(const list of Object.values(sets))list.sort((a,b)=>(b.at||0)-(a.at||0));
  return sets;
}

// 备份和词表只有索引。音频地址与时间段一律来自本站题组，错题依据按说话先后播放。
export function queueLines(item,recording){
  if(!recording?.audio?.src||recording.id!==item?.lesson?.id)return [];
  let ids;
  if(item.line!==undefined)ids=new Set([item.line]);
  else{
    const q=recording.questions?.[item.q];
    if(!q||q.id!==item.qid||!Array.isArray(q.evidence))return [];
    ids=new Set(q.evidence.map(String));
  }
  return recording.sentences.flatMap((line,index)=>
    ids.has(String(line.id))&&typeof line.en==='string'&&
    Number.isFinite(line.start)&&Number.isFinite(line.end)&&line.start>=0&&line.end>line.start
      ? [{line,index}]:[]);
}
