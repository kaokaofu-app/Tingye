import test from 'node:test';
import assert from 'node:assert/strict';
import {sentenceQueues,queueLines} from '../public/sentence-queue.mjs';
import {hasLessonWork,validLesson} from '../public/study-schema.mjs';

test('收藏和生词按句合并，备份只用站内索引',()=>{
  const state={pins:{s02:1743333344555},notes:{s03:'漏听了连读'}};
  assert.equal(validLesson(state),true);
  assert.equal(hasLessonWork({pins:state.pins}),true);
  assert.equal(validLesson({pins:{s02:'http://other.invalid'}}),false);
  const library=[{id:'test'}];
  const word={term:'working',lineId:'s01',lessonId:'test'};
  const saved={lessons:{test:state,other:state},words:{working:word,out:{...word,term:'out'},another:{...word,lessonId:'unknown'}}};
  const lists=sentenceQueues({saved,library});
  assert.deepEqual(lists.words.map(q=>q.terms),[['working','out']]);
  assert.deepEqual(lists.pins.map(q=>q.line),['s02']);
  assert.equal(lists.notes[0].note,'漏听了连读');
});

test('同一道题取一次，按原声顺序连听依据，正确题和错位素材不播放',()=>{
  const lesson={id:'cet4-2024-06-1-full',questions:[{id:'q1',evidence:['b','a']},{id:'q2'}],
    audio:{src:'/local.mp3'},sentences:[{id:'a',en:'one',start:1,end:2},{id:'b',en:'two',start:3,end:4}]};
  const saved={},paper='cet4-2024-06-1';
  const {errors}=sentenceQueues({library:[lesson],saved,errors:[{l:lesson,i:0},{l:lesson,i:1,done:true}],
    issues:[{part:'listening',n:1,paper}],papers:[{id:paper,hasListening:true}]});
  assert.equal(errors.length,1);
  assert.deepEqual(queueLines(errors[0],lesson).map(x=>x.index),[0,1]);
  assert.deepEqual(queueLines({...errors[0],qid:'else'},lesson),[]);
  assert.deepEqual(queueLines(errors[0],{...lesson,id:'else'}),[]);
});
