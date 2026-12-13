import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {restorePromptCues} from '../service/prompt-cues.mjs';

function lesson() {
  const questions = Array.from({length:25},(_,i)=>({prompt:'What is item ' + (i+1) + '?'}));
  const sentences = questions.flatMap((q,i) => [
    {id:'n'+i, start:i*10, end:i*10+1, en:'Question '+(i+1)+'.'},
    {id:'p'+i, start:i*10+1.5, end:i*10+4, en:q.prompt}
  ]);
  const wordTimings = Object.fromEntries(questions.map((_,i) => ['p'+i,[0,50,50,100,100,150,150,250]]));
  return {audio:{duration:250}, exam:{sections:[{}]}, sentences, questions, wordTimings};
}

test('补齐录音题干，不触碰人工打点，不改变原文与时间轴', () => {
  const data = lesson();
  const saved = JSON.stringify(data.sentences);
  data.questions[1].promptAudio = {start:11.75,end:13.99};
  restorePromptCues(data);
  assert.equal(JSON.stringify(data.sentences),saved);
  assert.deepEqual(data.questions[0].promptAudio,{start:1.5,end:4});
  assert.deepEqual(data.questions[1].promptAudio,{start:11.75,end:13.99});
  assert.equal(data.questions.filter(q=>q.promptAudio).length,25);
});

test('题干同句报号、跨句缩写、误接下一材料的标题均按实际词级边界裁剪', () => {
  const data = lesson();
  data.sentences[1].en = 'Question one. What is item 1?';
  data.wordTimings.p0 = [0,25,25,60,60,90,90,130,130,190,190,250];
  data.sentences[3].en += ' Passage';
  data.wordTimings.p1 = [0,50,50,100,100,150,150,220,220,250];
  data.questions[2].prompt = 'What about the U.S. Post Office?';
  data.sentences[5].en = 'What about the U.S.';
  data.wordTimings.p2 = [0,45,45,95,95,135,135,185,185,250];
  data.sentences.splice(6,0,{id:'tail',en:'Post Office.',start:24.2,end:25.7});
  data.wordTimings.tail = [0,80,80,150];
  restorePromptCues(data);
  assert.deepEqual(data.questions[0].promptAudio,{start:2.1,end:4});
  assert.deepEqual(data.questions[1].promptAudio,{start:11.5,end:13.7});
  assert.deepEqual(data.questions[2].promptAudio,{start:21.5,end:25.7});
});

test('题号不符、重复、文字差异、缺词级标记、时间异常和越界均拒绝猜测', () => {
  const data = lesson();
  data.sentences[0].en = 'Question 2.';
  data.sentences.push({...data.sentences[3],id:'repeated'});
  data.sentences[5].en = 'What was item 3?';
  delete data.wordTimings.p3;
  data.wordTimings.p4[0] = 51;
  data.audio.duration = 243;
  restorePromptCues(data);
  for (const i of [0,1,2,3,4,24]) assert.equal(data.questions[i].promptAudio,undefined);
  assert.ok(data.questions[5].promptAudio);
});

test('超过 1.5 秒的跨句空隙和题号时序倒置，均不标记为可回听', () => {
  const data = lesson();
  [data.sentences[0],data.sentences[2]].forEach((s,i)=>s.en='Question '+(2-i)+'.');
  [data.sentences[1],data.sentences[3]].forEach((s,i)=>s.en='What is item '+(2-i)+'?');
  data.questions[2].prompt = 'What is item 3 today?';
  data.sentences.splice(6,0,{id:'tail',en:'Today?',start:26,end:27});
  data.wordTimings.tail=[0,100];
  restorePromptCues(data);
  for (const i of [0,1,2]) assert.equal(data.questions[i].promptAudio,undefined);
});

const raw = id => new URL('../private-content/five6/' + id + '-full.json', import.meta.url);
test('核听修正只针对确切版本，题面与原稿仍保留两种说法', {skip:!existsSync(raw('cet6-2025-06-1'))}, () => {
  const sample = JSON.parse(readFileSync(raw('cet6-2025-06-1'),'utf8'));
  const changed = structuredClone(sample);
  changed.sentences.find(s=>s.id==='s255').start += .1;
  restorePromptCues(changed);
  assert.equal(changed.questions[22].promptAudio,undefined);
  assert.deepEqual(changed.wordTimings.s257,[0,4]);
  for (const prefix of ['/private-content/','/content/']) {
    const lesson = structuredClone(sample);
    lesson.audio.src = lesson.audio.src.replace('/private-content/',prefix);
    restorePromptCues(lesson);
    const q = lesson.questions[22];
    assert.deepEqual(q.evidence,['s229']);
    assert.equal(q.promptAudio.start,1511.28);
    assert.equal(q.promptAudio.end,1516.92);
    assert.match(q.promptAudio.note,/one city.*one study/);
    assert.match(q.prompt,/one study/);
    assert.match(lesson.sentences.find(s=>s.id==='s256').en,/one city/);
    assert.deepEqual(lesson.wordTimings.s257,[0,42]);
    const copy = structuredClone(lesson);
    restorePromptCues(lesson);
    assert.deepEqual(lesson,copy);
  }
});

test('证据只去掉核对过的报号句，保留完整的税收用途说明', {skip:!existsSync(raw('cet6-2021-12-2'))}, () => {
  const sample = JSON.parse(readFileSync(raw('cet6-2021-12-2'),'utf8'));
  const changed = structuredClone(sample);
  changed.sentences.find(s=>s.id==='s28').en += ' Extra information.';
  restorePromptCues(changed);
  assert.deepEqual(changed.questions[3].evidence,['s26','s27','s28']);
  restorePromptCues(sample);
  assert.deepEqual(sample.questions[3].evidence,['s26','s27']);
});

test('重叠的 30 毫秒只调整指定句的末词与结束时间，更换录音时不复用', {skip:!existsSync(raw('cet6-2021-12-1'))}, () => {
  const sample = JSON.parse(readFileSync(raw('cet6-2021-12-1'),'utf8'));
  const changed = structuredClone(sample);
  changed.audio.src = '/another.mp3';
  restorePromptCues(changed);
  assert.equal(changed.sentences.find(s=>s.id==='s27').end,115.77);
  restorePromptCues(sample);
  const previous = sample.sentences.find(s=>s.id==='s27');
  assert.equal(previous.end,sample.sentences.find(s=>s.id==='s28').start);
  assert.equal(Math.round((previous.end-previous.start)*100),sample.wordTimings.s27.at(-1));
  assert.deepEqual(sample.wordTimings.s28,changed.wordTimings.s28);
});
