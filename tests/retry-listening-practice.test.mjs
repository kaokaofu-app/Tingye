import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {listeningUnits, speakingGap} from '../public/listening-session.js';
import {compareDrillWords, restoreDrillValues} from '../public/listening-drills.js';
import {transcriptSearchText} from '../public/transcript-tools.js';
import {alignDictation} from '../public/dictation-alignment.mjs';
import {checkDictation} from '../service/listening-review.mjs';
import {createCatalog} from '../service/library.mjs';

test('长句只在逐词边界完整时分段，译文保留整句，重排原文不得丢字符',()=>{
  const line={id:'a',start:10,end:29,en:'One two three four five six, seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen.',zh:'原译文'};
  const times=Array.from({length:18},(_,i)=>[100*i,100*i+90]).flat();
  const data={sentences:[line],wordTimings:{a:times}};
  const split=listeningUnits(data,true);
  assert.equal(split.length,2);
  assert.equal(split.map(unit=>unit.text).join(''),line.en);
  assert.equal(split[0].end,16);
  assert.equal(split[0].end,split[1].start);
  assert.equal(split[1].translation,line.zh);
  for(const [i,v] of [[1,0],[2,50],[3,NaN],[35,2100]]){
    const broken=times.slice();broken[i]=v;
    const result=listeningUnits({...data,wordTimings:{a:broken}},true);
    assert.equal(result.length,1);
    assert.deepEqual(result[0].tokens,[]);
  }
  assert.equal(listeningUnits({sentences:[line]},true)[0].text,line.en);
});

test('跟读留白按实际语速折算，不修改原音轨时钟',()=>{
  const unit={start:18.5,end:24.5};
  assert.equal(speakingGap(unit,1),6);
  assert.equal(speakingGap(unit,2),3);
  assert.equal(speakingGap(unit,.75),8);
  assert.equal(speakingGap(unit,NaN),6);
  assert.equal(speakingGap(unit,0),6);
});

test('选词按候选下标去重，过期候选、异常草稿和额外输入不占新的空位',()=>{
  const slots=[1,3,5,7];
  assert.deepEqual(restoreDrillValues([1,1,5,99,7],'choice',slots),[1,null,5,null]);
  assert.deepEqual(restoreDrillValues([1,3,null,7],'choice',slots),[1,3,null,7]);
  assert.deepEqual(restoreDrillValues([1,3,null,'word'],'cloze',slots),['','','','word']);
  assert.deepEqual(restoreDrillValues({toString:'bad'},'choice',slots),[]);
  assert.equal(restoreDrillValues(['x'.repeat(500)],'cloze',slots)[0].length,100);
});

test('整句听写显示漏词、替换和多写，忽略合理排版差异，保留后文对齐',()=>{
  const expected="She’s here with a well-known scientist.";
  assert.ok(compareDrillWords(expected,"SHE'S here with a well‑known scientist").correct);
  assert.deepEqual(compareDrillWords(expected,"She's with a well-known scientist").changes,[{kind:'missing',expected:'here'}]);
  assert.deepEqual(compareDrillWords(expected,"She's there with a well-known scientist!").changes,[{kind:'wrong',expected:'here',typed:'there'}]);
  assert.deepEqual(compareDrillWords(expected,"She's here with a very well-known scientist!").changes,[{kind:'extra',typed:'very'}]);
  assert.deepEqual(compareDrillWords('A B C','B C A').changes,[{kind:'missing',expected:'A'},{kind:'extra',typed:'A'}]);
  assert.equal(compareDrillWords('A','a',false).correct,false);
  assert.equal(alignDictation(['word'],Array(501).fill('word')),null);
  assert.equal(alignDictation(null,[]),null);
  assert.deepEqual(alignDictation(['YES'],['yes'],{normalize:v=>v.toLowerCase()}),[]);
  assert.deepEqual(alignDictation(['A','B'],[]),[{kind:'missing',expected:'A'},{kind:'missing',expected:'B'}]);
  assert.deepEqual(alignDictation([],['A','B']),[{kind:'extra',typed:'A'},{kind:'extra',typed:'B'}]);
  assert.equal(compareDrillWords('one sentence','a '.repeat(501)),null);
  assert.equal(checkDictation('It’s all right',"it's ALL right.").correct,true);
  assert.equal(checkDictation('It is right','It was right').changes[0].kind,'replace');
});

test('原文搜索兼容中英文输入法和变体连字符，空查询保持为空',()=>{
  assert.equal(transcriptSearchText(' ＴＨＡＴ’Ｓ \t a  NEWS‑report '),"that's a news-report");
  assert.equal(transcriptSearchText('我们  今天'),'我们 今天');
  assert.equal(transcriptSearchText(null),'');
});

const root=fileURLToPath(new URL('../',import.meta.url));
const available=existsSync(new URL('../private-content/five6/cet6-2025-06-1-full.json',import.meta.url));
test('本机题库全量拆句，所有片段都在对应原句内、连续且可还原', {skip:!available}, async()=>{
  const library=await createCatalog(root,true)(true);
  let words=0,units=0;
  for(const lesson of library.lessons) {
    const rows=listeningUnits(lesson,true);
    const text=lesson.sentences.map(()=>''),end=lesson.sentences.map(s=>s.start);
    for(const part of rows) {
      const s=lesson.sentences[part.line];
      assert.ok(part.tokens.length,lesson.id+' '+s.id);
      assert.equal(part.start,end[part.line]);
      assert.ok(part.end>part.start&&part.end<=s.end);
      text[part.line]+=part.text;
      end[part.line]=part.end;
      words+=part.tokens.length;
      units++;
    }
    assert.deepEqual(text,lesson.sentences.map(s=>s.en));
    assert.deepEqual(end,lesson.sentences.map(s=>s.end));
  }
  assert.ok(words>=114095&&units>9413);
});
