import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseQuestions,correct} from '../public/personal-bank.mjs';

test('从表格粘贴时保留最后一道题的空列和引号内换行',()=>{
  const [q,r]=parseQuestions('\ufeff题目\tA\tB\t答案\t解析\t开始秒\n"How\nlong?"\tOne hour\tTwo hours\tb\t说明\t3.5\nGo ___\t\t\thome|back home\t\t');
  assert.equal(q.question,'How\nlong?');
  assert.equal(q.start,3.5);
  assert.equal(correct(q,'B'),true);
  assert.equal(correct(q,'A'),false);
  assert.deepEqual(r.options,[]);
  assert.equal(correct(r,' BACK   Home '),true);
  assert.equal(correct(r,''),false);
  assert.equal(r.start,null);
});

test('题目 JSON 往返能保留单元名、阶段和原文，无需附带用户作答',()=>{
  const [q]=parseQuestions('题干,答案,原文,材料,解析,开始秒\n"One, two, ___",three,one two three,听力一,计数,0');
  const meta={};
  const copy=parseQuestions(JSON.stringify({title:'高一英语',level:'高中',questions:[q]}),meta);
  assert.deepEqual(meta,{title:'高一英语',level:'高中'});
  assert.deepEqual(copy,[q]);
  assert.equal(copy[0].start,0);
});

test('预览时拒绝歧义列、缺项、重复题、无效时间或不存在的选项',()=>{
  for(const [data,reason] of [
    ['题目,A,B,答案,answer\n?,one,two,A,B',/重复列/],
    ['题目,A,B,答案\n?,one,two,C',/字母/],
    ['题目,A,B,答案\n?,one,,B',/选项/],
    ['题目,答案,开始秒\n?,one,-1',/开始秒/],
    ['题目,答案\n?,one\n?,two',/重复/],
    ['题目,答案\n?,one||two',/备选/],
    ['题目,答案\n?,one,extra',/列数/],
    [JSON.stringify(Array(301).fill({})),/300/],
    [',',/没有读到试题/]
  ])assert.throws(()=>parseQuestions(data),reason);
});
