import test from 'node:test';
import assert from 'node:assert/strict';
import {sameSpelling,recallParts,recallClue} from '../public/word-recall.mjs';

test('多个空、标点、收缩词、复合词与多词短语的边界',()=>{
  assert.deepEqual(recallParts('The job is the job.','the'),['',' job is ',' job.']);
  assert.deepEqual(recallParts('Do you work? Homework, worked, work-life.','work'),['Do you ','? Homework, worked, work-life.']);
  assert.deepEqual(recallParts("It's HERE. It’s not late; it’s great.","it's"),['',' HERE. '," not late; "," great."]);
  assert.deepEqual(recallParts('Remote \n work is important.','remote work'),['',' is important.']);
  assert.equal(recallParts("Don't go.","don"),null);
  assert.equal(recallParts('growing','grow'),null);
});

test('格式、字母大小写与引号等价，词形、空答案与错拼不可通过',()=>{
  assert.ok(sameSpelling('   takes   ＯＦＦ ','takes off'));
  assert.ok(sameSpelling(" I'VE ","I’ve"));
  for(const [a,b] of [['',''],['work','worked'],["its","it's"],['off','of'],['look after','lookafter']]){
    assert.equal(sameSpelling(a,b),false);
  }
});

test('不将词条解析为正则，提示不泄露已收录的原词',()=>{
  assert.deepEqual(recallParts('code C++ or C#.','C++'),['code ',' or C#.']);
  assert.equal(recallParts('aaa','(a+)+'),null);
  assert.equal(recallParts(null,'sun'),null);
  assert.equal(recallClue({meaning:'在家(remote work)远程办公',term:'remote work'}),'在家(____)远程办公');
  assert.ok(!recallClue({meaning:"  can’t",term:"can't"}).includes("can"));
});
