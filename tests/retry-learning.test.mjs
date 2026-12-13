import assert from 'node:assert/strict';
import test from 'node:test';
import {examTerms,paperMatches} from '../public/catalog.mjs';
import {joinReviewRows,reviewSearch} from '../public/review-list.js';
import {learningPlan,learningReport} from '../public/learning-center.js';
import {gradeReview} from '../public/review-schedule.mjs';
import {analyzeAttempt,upcomingWork} from '../public/learning-metrics.mjs';

const exam={id:'cet6-2025-06-1',year:2025,month:6,level:6,set:1};

test('考期检索接受全称与全角，不能把考试等级和年份当作月份',()=>{
  const matches=term=>paperMatches(exam,examTerms(term));
  for(const term of ['2025 年 6 月 · 大学英语六级第一套','２０２５.０６ 英语６级第１套','2025-6 CET - 6 一套','2025年六 月六 级']){
    assert.equal(matches(term),true,term);
  }
  for(const term of ['六月四级','12 月','2026','大学英语四级第一套','英语','2025 年第三套'])assert.equal(matches(term),false,term);
});

test('错题题号按完整数字匹配，兼容标题、原题干和断网时的卷号',()=>{
  const paper=exam.id;
  const rows=joinReviewRows(Array.from({length:55},(_,i)=>({
    paper,n:i+1,title:'2025 年 6 月 · 六级第一套',part:i<25?'listening':'reading',done:false
  })),[],[],[],{[paper]:{prompts:{32:'Why is it the author’s choice?'}}});
  const find=q=>rows.filter(reviewSearch(q)).map(row=>row.n);
  for(const term of ['第2题','第 2 题','2','Q2','Q.02','Question 2','２０２５年６月 大学英语六级 Ｑ２'])assert.deepEqual(find(term),[2],term);
  for(const term of ['Q0','第92题','第2题 Q32','第32题 四级','2025.12','Q2 选词填空'])assert.deepEqual(find(term),[],term);
  for(const term of ['2025年6月','2025.06','2025 年 六月 CET6'])assert.equal(find(term).length,55,term);
  assert.deepEqual(find("Q32 author's"),[32]);
  assert.deepEqual(find('选词填空 Q32 六级'),[32]);
});

test('共用录音按原卷套号检索，短篇摘录继承母卷考期，独立原声仍可按英文题干检索',()=>{
  const shared={...exam,id:'cet6-2025-06-3',set:3,material:exam.id};
  const q={prompt:'What did he find?',material:{kind:'讲座'}};
  const l={id:exam.id+'-full',title:'甲',questions:[q]};
  const clips=[
    {l:{id:'clip',parentPaperId:l.id,title:'摘录'},q:{...q,originalNumber:2},i:0,a:{},done:false},
    {l:{id:'lesson',title:'独立素材'},q:{prompt:'How has it changed since 2018?'},i:0,a:{},done:false},
  ];
  const rows=joinReviewRows([{paper:shared.id,n:1,part:'listening',title:'整卷'}],clips,[l],[exam,shared]);
  const find=q=>rows.filter(reviewSearch(q)).map(row=>row.title);
  assert.deepEqual(find('2025.06 六级 第三套 Q1 讲座'),['整卷']);
  assert.deepEqual(find('2025 年 6 月 六级 第一套'),['摘录']);
  assert.deepEqual(find('Q2 did he'),['摘录']);
  assert.deepEqual(find('since 2018'),['独立素材']);
});

test('学习记录仅统计模考详情能打开的成绩，损坏的时间、标记和选项都跳过',()=>{
  const id='lesson',lesson={id,exam:{},questions:[{answer:0,options:['A','B']}]};
  let row={id:'run',paperId:id,status:'done',choices:[0],finishedAt:Date.now()};
  const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  try{
    Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:()=>JSON.stringify(row)}});
    const report=()=>learningReport([],[lesson]);
    assert.equal(report().listening[0].right,1);
    const good=row;
    for(const patch of [{finishedAt:'bad'},{flags:[1]},{id:''},{choices:[2]},{status:'active'}]){
      row={...good,...patch};
      assert.equal(report().listening.length,0);
      assert.deepEqual(report().skills,[]);
    }
  }finally{
    if(previous)Object.defineProperty(globalThis,'localStorage',previous);
    else delete globalThis.localStorage;
  }
});

test('生词和错题共用到期边界，跨年零点不重复计入未来安排',()=>{
  const now=new Date(2026,11,31,23,58).getTime();
  const tomorrow=new Date(2027,0,1).getTime();
  const words={first:{term:'first'},word:{term:'word',review:{dueAt:new Date(now+60000).toISOString()}}};
  const rows=[gradeReview({part:'listening',done:false},'A','A',now),{part:'reading',done:false}];
  assert.deepEqual(learningPlan(rows,words,now),{open:1,again:0,words:1,next:now+60000});
  const days=upcomingWork(rows,words,now);
  assert.equal(days[0].words,1);
  assert.equal(days[1].date,tomorrow);
  assert.equal(days[1].exercises,1);
  assert.deepEqual(learningPlan(rows,words,now+60000),{open:1,again:0,words:2,next:tomorrow});
  assert.deepEqual(learningPlan(rows,words,tomorrow),{open:1,again:1,words:2,next:Infinity});
  assert.equal(upcomingWork(rows,words,tomorrow).some(d=>d.words||d.exercises),false);
});

test('仅阅读卷缺少的 25 道听力不能计为漏答，题库变化导致总分不符时跳过分析',()=>{
  const score={answers:{reading:{26:'A',53:'B'},listening:{}},right:1,wrong:1,blank:28};
  const parts=analyzeAttempt(score,{answers:'A'.repeat(30)});
  assert.deepEqual(parts.map(r=>[r.type,r.correct,r.answered,r.blank]),[
    ['选词填空',1,1,9],['长篇匹配',0,0,10],['仔细阅读',0,1,9]
  ]);
  assert.equal(analyzeAttempt(score,{answers:'C'.repeat(30)}),null);
  assert.equal(analyzeAttempt(score,{answers:'A'.repeat(55)}),null);
});
