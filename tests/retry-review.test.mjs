import test from 'node:test';
import assert from 'node:assert/strict';
import {gradeReview, isReviewDue, nextReviewDue} from '../public/review-schedule.mjs';
import {readingQuestion, writeReadingRetry} from '../public/reading-retry.js';

const sample = Object.freeze({paper:'cet4-2026-06-1', title:'四级第一套', n:32, part:'reading', first:'', done:false});
const date = (days, hour = 0) => new Date(2026, 2, 7 + days, hour, 0, 0, 0).getTime();

for (const part of ['reading', 'listening']) {
  test(part + ' 重做保留首次答案，按当地自然日 1/3/5/7 复习', () => {
    const row = {...sample, n:part === 'reading' ? 32 : 1, part, first:'B'};
    assert.equal(isReviewDue(row), true);
    assert.equal(nextReviewDue(row), null);
    const missed = gradeReview(row, 'C', 'A', date(0,20));
    assert.equal(missed.done, false);
    assert.equal(missed.review.attempts, 1);
    assert.equal(missed.review.stage, 0);
    let completed = gradeReview(missed, 'A', 'A', date(0,23));
    assert.equal(row.review, undefined);
    assert.equal(missed.done, false);
    assert.equal(completed.done, true);
    assert.equal(completed.first, 'B');
    for (const day of [1,3,5,7]) {
      const due = date(day);
      assert.equal(nextReviewDue(completed), due);
      assert.equal(isReviewDue(completed, due-1), false);
      const early = gradeReview(completed, 'A', 'A', due-1);
      assert.equal(early.review.stage, completed.review.stage);
      assert.equal(isReviewDue(early, due), true);
      completed = gradeReview(early, 'A', 'A', due);
    }
    assert.equal(completed.review.stage, 5);
    assert.equal(completed.review.attempts, 10);
    assert.equal(nextReviewDue(completed), null);
    assert.equal(isReviewDue(completed, date(50)), false);
    const restart = gradeReview(completed, 'D', 'A', date(55));
    assert.equal(restart.review.stage, 0);
    assert.equal(isReviewDue(restart), true);
    assert.equal(nextReviewDue(gradeReview(restart, 'A', 'A', date(60))), date(61));
  });
}

test('迟到多日的复习每次只前进一轮，旧记录不会凭空变成到期', () => {
  const old = {...sample, done:true};
  assert.equal(isReviewDue(old), false);
  const first = gradeReview(old,'B','B',date(0));
  const late = gradeReview(first,'B','B',date(20,9));
  const sameDay = gradeReview(late,'B','B',date(20,15));
  assert.equal(nextReviewDue(late), date(21));
  assert.equal(sameDay.review.stage, 2);
  assert.equal(sameDay.first, '');
  assert.equal(isReviewDue({...late,part:'writing'}), false);
  assert.equal(nextReviewDue({...late,review:{...late.review, anchor:Infinity}}), null);
  assert.throws(() => gradeReview(sample, '', 'A'), TypeError);
  assert.throws(() => gradeReview(sample, ['A'], 'A'), TypeError);
  assert.throws(() => gradeReview({...sample,part:'writing'}, 'B','A'),TypeError);
});

test('阅读选词规范化双栏字母顺序，百分比不作为空位，歧义或无效题不判分', () => {
  const options = Object.fromEntries([...'AIBJCKDLEMFNGOH'].map(k => [k, 'word' + k]));
  const question = {n:32, key:'O', stem:'第 32 空', options};
  const block = {questions:[question],article:'Up 〔32〕%. The score is ___32___ high.'};
  const paper = {reading:{keys:{32:'O'},blocks:[block]}};
  const view = readingQuestion(paper,32);
  assert.equal(view.letters.join(''),'ABCDEFGHIJKLMNO');
  assert.match(view.sections[0],/32%/);
  assert.equal(view.q.options.O,'wordO');
  assert.equal(readingQuestion(paper,33),null);
  block.article+=' ___32___ again.';
  assert.equal(readingQuestion(paper,32),null);
  block.article='The score is ___32___ high.';
  paper.reading.keys[32]='A';
  assert.equal(readingQuestion(paper,32),null);
  paper.reading.keys[32]='O';
  delete question.options.B;
  assert.equal(readingQuestion(paper,32),null);
});

test('匹配段落与仔细阅读都要有可定位原文', () => {
  const match={n:36,stem:'36. The author lives abroad.',key:'B',options:{A:'A',B:'B'}};
  const choose={n:46,stem:'Why did she go there?',key:'C',options:{A:'A.',C:'C.',B:'B.',D:'D.'}};
  const paper={reading:{keys:{36:'B',46:'C'},blocks:[
    {questions:[match],article:'A. Today is Monday.\n\nB　The author lives in Singapore.'},
    {questions:[choose],article:'She went there to learn.'}
  ]}};
  assert.equal(readingQuestion(paper,36).stem,'The author lives abroad.');
  assert.equal(readingQuestion(paper,46).letters.join(''),'ABCD');
  paper.reading.blocks[0].article='A. Today is Monday.';
  paper.reading.blocks[1].article=' ';
  assert.equal(readingQuestion(paper,36),null);
  assert.equal(readingQuestion(paper,46),null);
});

test('错题保存只改本题，拒绝旧快照，失败时仍可重试', () => {
  const key = 'tingye.correction.' + sample.paper + '.reading.' + sample.n;
  const phase = 'tingye.paper.' + sample.paper + '.attempt';
  const memory = new Map([[key,JSON.stringify(sample)],[phase,'score'],['neighbor','keep']]);
  const storage = {getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
  const before = {raw:memory.get(key),phase:memory.get(phase)};
  const graded = gradeReview(sample,'B','B');
  assert.equal(writeReadingRetry(before,graded,{...storage,setItem:()=>{throw new Error('quota');}}),'unavailable');
  memory.set(phase,'next');
  assert.equal(writeReadingRetry(before,graded,storage),'stale');
  assert.equal(memory.get(key),before.raw);
  memory.set(phase,'score');
  assert.equal(writeReadingRetry(before,graded,storage),'saved');
  assert.deepEqual(JSON.parse(memory.get(key)),graded);
  assert.equal(memory.get(phase),'score');
  assert.equal(memory.get('neighbor'),'keep');
  assert.equal(writeReadingRetry(before,graded,storage),'stale');
});
