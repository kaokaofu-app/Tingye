import assert from 'node:assert/strict';
import test from 'node:test';
import {validListeningChoice,draftOf,checkedAnswer,answerFrom} from '../public/listening-history.mjs';

test('完整题目与只含选项数的目录按相同范围读取，当前漏答和未答草稿明确分开',()=>{
  for (const field of [{options:['A','B','C','D']},{optionCount:4}]){
    const q={id:'q1',answer:2,...field};
    for (const x of [0,3])assert.equal(draftOf({drafts:{q1:x}},q),x);
    for (const x of [4,11,'2',{},[],null,-2,-1.1,NaN]){
      assert.equal(draftOf({drafts:{q1:x}},q),null);
      assert.equal(checkedAnswer(q,{selected:x}),undefined);
    }
    assert.equal(draftOf({drafts:{q1:-1}},q),null);
    assert.deepEqual(checkedAnswer(q,{selected:-1,firstWrong:-1}),{selected:-1,firstWrong:-1});
    assert.equal(validListeningChoice(q,3),true);
  }
});

test('整卷优先，受损父卷不遮住合法题组；读取不改源记录',()=>{
  const lesson={id:'n1',parentPaperId:'paper'},q={id:1,answer:2,optionCount:4};
  const lessons={paper:{answers:{1:{selected:11}}},n1:{answers:{1:{selected:3,firstWrong:10,attempts:2}}}};
  const before=structuredClone(lessons);
  assert.deepEqual(answerFrom(lessons,lesson,q),{selected:3,attempts:2});
  assert.deepEqual(lessons,before);
  lessons.paper.answers[1]={selected:2,firstWrong:0};
  assert.deepEqual(answerFrom(lessons,lesson,q),{selected:2,firstWrong:0});
});
