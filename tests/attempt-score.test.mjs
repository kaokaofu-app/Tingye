// Node 22.18+ 内置 TypeScript 支持，直接测试生产判卷代码，无需编译第二套算法。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,existsSync} from 'node:fs';
import {gradeExam} from '../practice-ui/lib/bank.ts';
import {capturePaper,matchesRecording} from '../public/paper-attempt.js';
import {arrangeLesson,arrangePaper} from '../service/question-layout.mjs';

test('百分之一分为最小单位，选词、听力各项与总分精确一致',()=>{
  const questions=Array.from({length:55},(_,i)=>{
    const no=i+1;
    return {no,part:no<26?'listening':'reading',kind:no<26||no>45?'mcq':no<36?'cloze':'matching',
      passage:no<26?undefined:no<36?'cloze':no<46?'matching':no<51?'passage1':'passage2',answer:'A'};
  });
  for(const level of ['cet4','cet6']){
    const one=gradeExam({level,questions},{'26':'A'});
    assert.equal(one.score,3.55);
    assert.equal(one.bySection[1].score,3.55);
    const full=gradeExam({level,questions},Object.fromEntries(questions.map(q=>[q.no,'A'])));
    assert.equal(full.score,497);
    assert.equal(full.max,497);
    assert.deepEqual(full.bySection.map(s=>s.score),[248.5,35.5,71,71,71]);
    assert.equal(gradeExam({level,questions:questions.slice(25)},{}).max,248.5);
  }
});

const source=new URL('../private-papers/',import.meta.url);
const readJson=url=>JSON.parse(readFileSync(url,'utf8'));
test('逐卷核对题号、选项、计分键、材料分段与录音索引，确保每套试卷使用自己的答案',
  {skip:!existsSync(new URL('catalog.json',source))},()=>{
  const catalog=readJson(new URL('catalog.json',source));
  assert.equal(catalog.length,72);
  let total=0,withAudio=0;
  for(const {id} of catalog){
    const paper=arrangePaper(readJson(new URL(id+'.json',source)));
    const listening=paper.listening.blocks?.flatMap(b=>b.questions)??[];
    const reading=paper.reading.blocks.flatMap(b=>b.questions);
    assert.equal(paper.id,id);
    assert.deepEqual(reading.map(q=>q.n),Array.from({length:30},(_,i)=>i+26),id);
    assert.equal(new Set(reading.slice(0,10).map(q=>q.key)).size,10,id);
    if(paper.listening.materialPaper){
      withAudio++;
      const recording=readJson(new URL('../private-content/five'+paper.level+'/'+paper.listening.materialPaper+'-full.json',source));
      arrangeLesson(recording);
      assert.ok(matchesRecording(paper,recording),id);
      assert.equal(matchesRecording(paper,{...recording,id:'wrong-edition'}),false,id);
      assert.equal(matchesRecording(paper,{...recording,questions:recording.questions.toReversed()}),false,id);
      assert.equal(listening.length,25,id);
      assert.equal(recording.questions.length,25,id);
      for(const [i,q] of listening.entries()){
        const audioQuestion=recording.questions[i];
        assert.equal(q.n,i+1,id);
        assert.equal(q.key,'ABCD'[audioQuestion.answer],id);
        assert.deepEqual([...'ABCD'].map(k=>q.options[k]),audioQuestion.options,id);
        assert.ok(q.material&&q.material.from<=q.n&&q.material.to>=q.n,id);
        assert.equal(q.material.from,audioQuestion.material.from,id);
        assert.equal(q.material.to,audioQuestion.material.to,id);
      }
    }else assert.equal(listening.length,0,id);
    const questions=[...listening,...reading];
    total+=questions.length;
    for(const q of questions){
      const part=q.n<26?paper.listening:paper.reading;
      assert.equal(part.keys[q.n],q.key,id+' '+q.n);
      assert.ok(Object.hasOwn(q.options,q.key),id+' '+q.n);
    }
    const result=capturePaper(paper,(part,n)=>paper[part].keys[n],()=> '');
    assert.equal(result.right,questions.length,id);
    assert.equal(result.blank+result.wrong,0,id);
  }
  assert.equal(withAudio,58);
  assert.equal(total,3610);
});
