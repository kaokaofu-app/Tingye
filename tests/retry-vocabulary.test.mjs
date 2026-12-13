import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {createCatalog} from '../service/library.mjs';
import {containsTerm} from '../public/lexicon.mjs';
import {vocabularyLine} from '../public/vocabulary-lines.mjs';

test('按词边界定位，优先保留学生点选的句子，不让猜测过的句号捆绑无关句子',()=>{
  const lesson={id:'story',sentences:[
    {id:1,en:'The house is quiet.'},{id:2,en:'He closed the door.'},{id:3,en:'He looked through the window.'}
  ]};
  assert.equal(vocabularyLine(lesson,'he',3).id,3);
  assert.equal(vocabularyLine(lesson,'he',1).id,2);
  assert.equal(vocabularyLine(lesson,'house','3').id,1);
  assert.equal(vocabularyLine(lesson,'look',3),null);
  assert.equal(vocabularyLine(lesson,'through the window',null).id,3);
  assert.equal(vocabularyLine(null,'word'),null);
});

const root=fileURLToPath(new URL('../',import.meta.url));
const available=existsSync(new URL('../private-content/five4/cet4-2026-06-2-full.json',import.meta.url));
test('所有课内词条能回到原课，变形只用于核过的版本，手输同名词不会继承近似定位',{skip:!available},async()=>{
  const {lessons}=await createCatalog(root,true)(true);
  let count=0,exact=0,anchors=0,variants=0;
  for(const lesson of lessons){
    for(const word of lesson.vocabulary||[]){
      count++;
      const id=word.sentenceId??word.lineId;
      const source=vocabularyLine(lesson,word.term,id,word);
      if(id!=null){anchors++;assert.equal(source?.id,id);}
      if(!source)continue;
      assert.ok(lesson.sentences.includes(source));
      if(containsTerm(source.en,word.term)){exact++;continue;}
      variants++;
      assert.equal(vocabularyLine(lesson,word.term,id),null);
      const changes={...lesson,sentences:lesson.sentences.map(s=>s===source?{...s,en:'Changed.'}:s)};
      assert.equal(vocabularyLine(changes,word.term,id,word),null);
      assert.equal(vocabularyLine({...lesson,id:lesson.id+'-changed'},word.term,id,word),null);
      const edit={...word,meaning:word.meaning+'（另一种含义）'};
      assert.equal(vocabularyLine({...lesson,vocabulary:[edit]},edit.term,id,edit),null);
    }
  }
  assert.ok(count>=475&&anchors>=44&&exact>=297&&variants>=167);
  // 同形多义不能总取最早一次出现的位置。
  const paper=lessons.find(x=>x.id==='cet4-2026-06-2-full');
  const item=paper.vocabulary.find(x=>x.term==='make up');
  const source=vocabularyLine(paper,item.term,null,item);
  assert.equal(source.id,'p7s1');
  assert.notEqual(source.id,vocabularyLine(paper,item.term,null).id);
  const demo=lessons.find(x=>x.id==='cet4-2020-12-1-n1');
  const phrase=demo.vocabulary.find(x=>x.term==='pose a threat to');
  assert.equal(vocabularyLine(demo,phrase.term,null,phrase),null);
});
