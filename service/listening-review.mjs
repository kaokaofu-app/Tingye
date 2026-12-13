import {alignDictation} from '../public/dictation-alignment.mjs';

// 整卷入口只用到选项、材料分组及交卷后可带去研习室的证据句。逐词时间轴、波形和全篇翻译按课读取。
const practiceViews=new WeakMap();
export function practiceView(paper,lesson) {
  if(!lesson||!paper.listening?.materialPaper||lesson.id!==paper.listening.materialPaper+'-full'){
    return {...paper,recording:null};
  }
  const cached=practiceViews.get(paper);
  if(cached?.lesson===lesson)return cached.view;
  const needed=new Set(lesson.questions.flatMap(q=>q.evidence));
  const recording={
    id:lesson.id, title:lesson.title, audio:{src:lesson.audio.src},
    exam:lesson.exam?.sections?{sections:lesson.exam.sections}:undefined,
    questions:lesson.questions.map(({id,paperNumber,prompt,options,answer,evidence,section,instructions,material})=>
      ({id,paperNumber,prompt,options,answer,evidence,section,instructions,material})),
    sentences:lesson.sentences.filter(s=>needed.has(s.id)).map(({id,en})=>({id,en}))
  };
  const view={...paper,recording};
  practiceViews.set(paper,{lesson,view});
  return view;
}

// 题号属于具体印本。先由该卷找到核实过的录音，再在同一个题组中定位原句。
export function reviewEvidence(paper,lesson,number){
  if(!paper||!lesson||lesson.id!==(paper.listening.materialPaper||paper.id)+'-full')return null;
  const i=lesson.questions.findIndex((q,index)=>Number(q.paperNumber??index+1)===number);
  if(i<0)return null;
  const question=lesson.questions[i];
  const sentences=new Map(lesson.sentences.map((s,index)=>[String(s.id),{...s,index}]));
  const evidence=question.evidence.map(id=>sentences.get(String(id)));
  if(!evidence.length||evidence.some(s=>!s))return null;
  return {paperId:paper.id,lessonId:lesson.id,number,questionIndex:i,audio:lesson.audio.src,evidence};
}

function words(text){
  return text.normalize('NFKC').toLowerCase().replace(/[’‘]/g,"'").match(/[a-z0-9]+(?:'[a-z0-9]+)*/g)||[];
}
export function checkDictation(reference,typed){
  const expected=words(reference),written=words(typed);
  if(!expected.length)return null;
  // 按词对齐。漏写一个词只影响这一处，后面的正确单词仍能核对。
  const changes=alignDictation(expected,written);
  return changes && {correct:changes.length===0,changes,reference};
}
