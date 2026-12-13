// 运行 node --test tests/attempt-state.test.mjs。所有写入使用内存，不读取本机同学的作答。
import test from 'node:test';
import assert from 'node:assert/strict';
import {paperAttempt,paperProgress,practiceUrl} from '../public/paper-attempt.js';
import {nextReviewDue,reviewAfterExam} from '../public/review-schedule.mjs';

const paper={
  id:'cet4-2021-12-1',year:2021,month:12,level:4,set:1,
  listening:{keys:{1:'C',2:'B'}},
  reading:{keys:{26:'A',27:'O',36:'H',37:'H',46:'D'},options:{36:{A:'A',H:'H'}}}
};
const base='tingye.paper.'+paper.id+'.';
const correction='tingye.correction.'+paper.id+'.';
const key=base+'attempt';
const progress=()=>paperProgress([paper]).get(paper.id);

function setup(t,initial=[]){
  const rows=new Map(initial);
  const storage={
    get length(){return rows.size;},
    key:i=>[...rows.keys()][i]??null,
    getItem:k=>rows.get(k)??null,
    setItem(k,v){rows.set(k,String(v));},
    removeItem(k){rows.delete(k);}
  };
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage});
  t.after(()=>{
    if(descriptor)Object.defineProperty(globalThis,'localStorage',descriptor);
    else delete globalThis.localStorage;
  });
  return {rows,storage};
}

test('目录只统计本轮的有效作答，兼容分散草稿与旧计时',t=>{
  const {rows}=setup(t,[
    [base+'exam.session',JSON.stringify({elapsed:13,flagged:[1,2]})],
    [base+'reading.26','O'],[base+'reading.27','O'],[base+'listening.1','C'],
    [base+'translation.draft','  '],[base+'exam.flag.2','0'],[base+'reading.46','not-a-letter']
  ]);
  const a=paperAttempt(paper);
  assert.deepEqual(a.read().released,[27]);
  assert.equal(a.readElapsedMs(),13000);
  assert.deepEqual(a.readFlags(),[1]);
  assert.equal(progress().answered,2);
  assert.equal(progress().flagged,1);
  assert.equal(progress().translation,false);
  assert.equal(progress().status,'active');
  assert.equal(a.pick(27,'O'),false);
  assert.equal(a.pick(26,''),true);
  assert.equal(a.pick(27,'O'),true);
  assert.deepEqual(a.read().answers,{1:'C',27:'O'});
  assert.equal(progress().position,'q27');
  assert.equal(a.draft('writing','My own draft'),true);
  assert.equal(progress().writing,true);
  assert.equal(progress().position,'part-writing');
  assert.equal(rows.get(base+'reading.26'),'O');
});

test('缺少听力的目录分母 30，空卷只开页或计时不算开始',t=>{
  setup(t);
  const reading={...paper,listening:{},hasListening:false};
  const a=paperAttempt(reading);
  assert.equal(a.saveElapsed(1234),true);
  assert.equal(a.saveElapsed(20),true);
  assert.equal(a.readElapsedMs(),1234);
  assert.equal(a.saveElapsed(-1),false);
  assert.equal(a.saveElapsed(Infinity),false);
  assert.equal(a.pick(1,'A'),false);
  assert.equal(a.flag(2,true),false);
  const p=paperProgress([reading]).get(paper.id);
  assert.equal(p.total,30);
  assert.equal(p.status,'new');
  assert.equal(a.pick(36,'C'),false);
  assert.equal(a.pick(36,'H'),true);
  assert.equal(a.pick(37,'H'),true);
  assert.equal(a.pick(46,'E'),false);
  assert.equal(a.pick(26,'P'),false);
  assert.equal(a.draft('translation',{}),false);
  assert.equal(a.draft('unknown','foo'),false);
  assert.equal(a.remember('q0'),false);
  assert.equal(a.remember('q56'),false);
  assert.equal(a.remember('q1'),false);
  assert.equal(a.remember('part-translation'),true);
  assert.equal(a.readPosition(),'part-translation');
  assert.equal(practiceUrl(reading.id,'q36'),'/practice/index.html?paper=cet4-2021-12-1#q36');
});

test('旧标签不覆盖新草稿和成绩，重做保留计时摘要与复习次数',async t=>{
  const prior={first:'A',done:true,review:{attempts:4,stage:3,anchor:124,choice:'A',lastAt:124},note:'保持'};
  const {rows}=setup(t,[[correction+'reading.46',JSON.stringify(prior)]]);
  const a=paperAttempt(paper),peer=paperAttempt(paper);
  assert.equal(await a.exclusive(()=>a.pick(1,'C','')),true);
  assert.equal(peer.pick(1,'A',''),false);
  assert.equal(peer.draft('writing','first',''),true);
  assert.equal(a.draft('writing','stale',''),false);
  assert.equal(a.pick(46,'B'),true);
  assert.equal(a.saveElapsed(10000),true);
  assert.equal(a.finish(11777),true);
  assert.equal(peer.pick(2,'C'),false);
  assert.equal(peer.finish(),false);
  assert.equal(peer.draft('translation','later'),false);
  assert.equal(a.flag(1,true),false);
  const done=paperAttempt(paper);
  assert.equal(done.read().drafts.writing,'first');
  assert.equal(done.result.right,1);
  assert.equal(done.result.wrong,1);
  assert.equal(done.result.blank,5);
  assert.equal(done.readElapsedMs(),11777);
  assert.equal(done.readPosition(),'');
  assert.equal(progress().status,'submitted');
  assert.equal(progress().submittedAt,done.result.submittedAt);
  assert.deepEqual(JSON.parse(rows.get(correction+'reading.46')).review,
    {...prior.review,choice:'B',stage:0,anchor:0,lastAt:progress().submittedAt});
  assert.equal(JSON.parse(rows.get(correction+'reading.46')).note,'保持');
  assert.equal(done.redo(),true);
  assert.equal(done.redo(),false);
  const next=paperAttempt(paper);
  assert.equal(next.round,1);
  assert.equal(next.history.length,1);
  assert.equal(next.history[0].elapsedMs,11777);
  assert.equal(next.readElapsedMs(),0);
  assert.deepEqual(next.read().answers,{});
  assert.equal(next.read().drafts.writing,'');
  assert.equal(progress().status,'new');
  assert.equal(next.pick(46,'D'),true);
  assert.equal(next.finish(1000),true);
  const after=JSON.parse(rows.get(correction+'reading.46'));
  assert.equal(after.first,'A');
  assert.equal(after.done,true);
  assert.equal(after.review.attempts,4);
  assert.equal(after.review.stage,1);
  assert.equal(after.review.anchor,progress().submittedAt);
  assert.equal(after.review.lastAt,after.review.anchor);
  assert.equal(after.review.choice,'D');
  assert.ok(nextReviewDue(after)>after.review.anchor);
});

test('复习计划与整卷共用错题，漏答不能沿用旧选项，答对不会跳级或推迟任务',()=>{
  const prior={attempts:4,stage:3,anchor:124,choice:'A',lastAt:424};
  const correct=reviewAfterExam(prior,true,'A',5000);
  assert.deepEqual(correct,prior);
  const missed=reviewAfterExam(correct,false,'',6000);
  assert.deepEqual(missed,{attempts:4,stage:0,anchor:0,choice:'',lastAt:6000});
  assert.equal(reviewAfterExam(null,false,'B',8000),undefined);
  assert.throws(()=>reviewAfterExam(prior,true,'',8000));
  const restored=reviewAfterExam(missed,true,'C',9000);
  assert.deepEqual(restored,{attempts:4,stage:1,anchor:9000,choice:'C',lastAt:9000});
});

test('交卷中途写满或最后写成绩失败，回滚本轮错题并保留全部作答',t=>{
  const {rows,storage}=setup(t,[[correction+'reading.26',JSON.stringify({first:'F',done:true})]]);
  const a=paperAttempt(paper);
  a.draft('translation','Do not lose this.');
  a.pick(26,'O');
  const baseline=new Map(rows);
  const write=storage.setItem;
  for(const fail of [correction+'reading.36',key]){
    storage.setItem=(k,v)=>{if(k===fail)throw new Error('quota');write(k,v);};
    assert.equal(a.finish(),false);
    assert.deepEqual(rows,baseline);
    assert.equal(a.current(),true);
    assert.equal(a.read().drafts.translation,'Do not lose this.');
  }
  storage.setItem=write;
  assert.equal(a.finish(),true);
  assert.equal(JSON.parse(rows.get(correction+'reading.26')).done,false);
});

test('损坏阶段记录只读保护，无法访问存储时页面仍可加载',t=>{
  const {rows,storage}=setup(t);
  const result={answers:{reading:{26:'A'},listening:{}},drafts:{writing:'',translation:''},right:1,wrong:0,blank:6};
  const history={right:0,wrong:0,blank:7,round:0,elapsedMs:0,submittedAt:0};
  rows.set(key,JSON.stringify({round:0,result}));
  assert.equal(paperAttempt(paper).invalid,false);
  for(const raw of ['{','null','{"round":-1}','{"round":0,"result":{}}',
    JSON.stringify({round:1,result:{...result,right:2}}),
    JSON.stringify({round:1,result:{...result,elapsedMs:-8}}),
    JSON.stringify({round:1,result:{...result,answers:{reading:{1:'A'},listening:{}}}}),
    JSON.stringify({round:1,result,history:[history,history]}),
    JSON.stringify({round:1,result,history:[{...history,submittedAt:undefined}]})]){
    rows.set(key,raw);
    const a=paperAttempt(paper);
    assert.equal(a.invalid,true);
    assert.equal(a.draft('writing','unsafe'),false);
    assert.equal(a.finish(),false);
    assert.equal(a.redo(),false);
    assert.equal(rows.get(key),raw);
    assert.equal(progress().invalid,true);
  }
  storage.getItem=()=>{throw new Error('unavailable');};
  const a=paperAttempt(paper);
  assert.equal(a.blocked,true);
  assert.equal(a.finish(),false);
  assert.equal(a.pick(46,'A'),false);
  assert.equal(a.readElapsedMs(),0);
});
