import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {locatePhrase,nearbyPhrases,wordRange} from '../public/lexicon.mjs';
import {quoteAt} from '../public/reading-words.mjs';
import {mergeWords} from '../public/word-review.mjs';
import {emptyData,validData} from '../public/study-schema.mjs';
import {takeExample} from '../public/paper-reference.mjs';
import {arrangePaper} from '../service/question-layout.mjs';

test('保存点击处的句子，第二个同形词对应第二处，长句不撑满备份',()=>{
  const text='Read this. The far city feels far away. Go home.';
  const start=text.indexOf('far away');
  const quote=quoteAt(text,start,start+3);
  assert.equal(quote.text,'The far city feels far away.');
  assert.equal(quote.start,quote.text.lastIndexOf('far'));
  const long='much '.repeat(202)+'kind words '+'also '.repeat(231);
  const offset=long.indexOf('kind');
  const cut=quoteAt(long,offset,offset+4);
  assert.ok(cut.text.length<=600);
  assert.equal(cut.text.slice(cut.start,cut.start+4),'kind');
});
test('点词推荐完整搭配，支持单词变形，不能跨标点猜测',()=>{
  const data={entries:{'remote work':'远程办公','work from home':'居家办公','take care of':'照料'},forms:{taken:'take',working:'work'}};
  assert.equal(nearbyPhrases(data,'Many enjoy remote work.','remote',2)[0].term,'remote work');
  assert.equal(nearbyPhrases(data,'They have taken care of it.','care',3)[0].base,'take care of');
  assert.equal(nearbyPhrases(data,'They enjoy working from home.','from',3)[0].term,'working from home');
  assert.deepEqual(nearbyPhrases(data,'Is it remote? Work there.','remote',2),[]);
  assert.deepEqual(nearbyPhrases(data,'Work remotely or try remote work.','work'),[]);
  const text='Try remote work.',m=nearbyPhrases(data,text,'work',2)[0];
  assert.deepEqual(locatePhrase(text,m.term,m.from),{from:1,to:3,left:4,right:15,count:3});
  assert.deepEqual(wordRange({en:text,start:3,end:4.5},[0,34,34,86,86,130],m.term,m.from).map(n=>+n.toFixed(2)),[3.3,4.36]);
});
test('词表只增加新词，保留释义与原句，异常条目不产生半次导入',()=>{
  const word={term:'action',meaning:'行动',lessonId:'',lineId:'',at:10,reading:{paper:'cet4-2021-12-1',number:46,text:'Their next action.',start:11}};
  const existing={action:word};
  const {next,skipped,added}=mergeWords(existing,[{term:' ACTION ',meaning:'行为'},{term:'Remote work',meaning:'远程办公'},{term:'remote work',meaning:'改写'}]);
  assert.equal(skipped,2);assert.equal(added,1);
  assert.equal(next.action,word);
  assert.ok(validData({...emptyData(),words:next}));
  assert.throws(()=>mergeWords(existing,[next['remote work'],{term:'constructor',meaning:'构造'}]));
  assert.equal(Object.keys(existing).length,1);
  for(const extra of [{start:45},{number:1},{paper:'../secret'},{url:'https://invalid.example/'},{text:'a'.repeat(601)}]){
    const wrong={...word,reading:{...word.reading,...extra}};
    assert.equal(validData({...emptyData(),words:{action:wrong}}),false);
  }
});
test('合并学习示例的标题必须唯一，结果不能包含下一套',()=>{
  const text='### 第 1 套\r\nLine one.\r\n\r\n## 第 2 套\r\nTwo.\r\n';
  assert.equal(takeExample(text,'第 1 套'),'Line one.');
  assert.equal(takeExample(text+text,'第 1 套'),'');
  assert.equal(takeExample(text,'不存在'),'');
});
const dir=new URL('../private-papers/',import.meta.url);
test('各套写译的配套文件只能按匹配指纹定位，换册自动退出',{skip:!existsSync(dir)},async()=>{
  const rows=JSON.parse(await readFile(new URL('catalog.json',dir),'utf8'));
  let pdf=0,md=0;
  for (const {id} of rows) {
    const src=JSON.parse(await readFile(new URL(id+'.json',dir),'utf8'));
    const paper=arrangePaper(structuredClone(src));
    const changed=arrangePaper({...src,answersUrl:'/paper-files/changed.pdf'});
    for(const part of ['writing','translation']){
      const ref=paper[part];
      if(paper.answersUrl.endsWith('.pdf')){
        assert.ok(Number.isInteger(ref.answerPage)&&ref.answerPage>0,id);pdf++;
      }else{
        const text=await readFile(new URL('assets/'+paper.answersUrl.split('/').at(-1),dir),'utf8');
        const section=takeExample(text,ref.answerHeading);
        assert.ok(section.length>190&&!section.includes('#'),id);
        md++;
      }
      assert.ok(!changed[part].answerPage&&!changed[part].answerHeading);
    }
  }
  assert.equal(pdf,138);assert.equal(md,6);
});
