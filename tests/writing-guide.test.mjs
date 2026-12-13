import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {arrangePaper} from '../service/question-layout.mjs';
import {writingGuide,writingCount,writtenStats} from '../public/writing-guide.mjs';
import {revisionChanges} from '../public/writing-revision.js';

test('字数仅依题面，区间两端都有效，保留英文缩写和连字符',()=>{
  const limits=writingGuide('You should write at least 120 words but no more than 180 words.');
  assert.equal(writingCount("can't self-study",null),'2 词');
  assert.equal(writingGuide('At least 20 words but no more than 10 words.'),null);
  assert.equal(writingCount('',limits),'0 词 / 120–180');
  assert.match(writingCount('work '.repeat(119),limits),/还差 1 词/);
  for (const n of [120,180]) assert.match(writingCount('work '.repeat(n),limits),/词数合适/);
  assert.match(writingCount('work '.repeat(181),limits),/超出 1 词/);
});

test('首句不计的版次，抄全了再扣，未明示的卷不替考生猜测',()=>{
  const prompt='An essay that begins with the sentence “Someone’s ready.” Write at least 150 words but no more than 200 words';
  const regular=writingGuide(prompt),extra=writingGuide(prompt+' (not including the sentence given).');
  const text="Someone's ready. I am too.";
  assert.equal(writtenStats(text,regular).count,5);
  assert.deepEqual(writtenStats(text,extra),{count:3,excluded:2,startsWithPrompt:true});
  assert.equal(writtenStats("Someone's really ready.",extra).count,3);
  assert.equal(writtenStats("Someone's",extra).count,1);
  assert.equal(writtenStats('A different start. '+text,extra).excluded,0);
});

test('修订对照保留原文换行，对 HTML 转义，限制超长对照',()=>{
  const change=revisionChanges('She write\nlearn.', 'She writes\n<learn>.');
  assert.equal(change.kind,'change');
  assert.match(change.html,/&lt;/);
  assert.doesNotMatch(change.html,/<learn>/);
  assert.ok(change.html.includes('\n'));
  assert.equal(revisionChanges('', 'a'.repeat(25000)).kind,'long');
  assert.equal(revisionChanges('same','same').kind,'same');
});

const dir=new URL('../private-papers/',import.meta.url);
test('真实套卷按印本更正，换版不擅改，第一套与第三套不再重复',{skip:!existsSync(dir)},async()=>{
  const rows=JSON.parse(await readFile(new URL('catalog.json',dir),'utf8'));
  const seen=new Set();
  for (const {id} of rows) {
    const paper=JSON.parse(await readFile(new URL(id+'.json',dir),'utf8'));
    const alt=structuredClone(paper);
    alt.pdf='/paper-files/changed.pdf';
    assert.equal(arrangePaper(alt).writing.prompt,paper.writing.prompt);
    const {prompt}=arrangePaper(paper).writing;
    assert.equal(arrangePaper(paper).writing.prompt,prompt);
    const {min,max}=writingGuide(prompt);
    assert.deepEqual([min,max],paper.level===4?[120,180]:[150,200],id);
    if (id==='cet6-2022-09-1') assert.match(prompt,/developing digital skills/);
    if (id==='cet6-2022-09-3') assert.match(prompt,/mutual trust/);
    if (id==='cet4-2024-06-2') assert.match(prompt,/university sports facilities/);
    if (id==='cet4-2024-06-3') assert.match(prompt,/university canteens/);
    const normalized=prompt.toLowerCase().replace(/[^a-z0-9]/g,'');
    assert.ok(!seen.has(normalized),id);
    seen.add(normalized);
  }
});
