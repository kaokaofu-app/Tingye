import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {listeningResults, materialStart, materialTypes} from '../public/listening-index.mjs';
import {createCatalog} from '../service/library.mjs';

const question = (n,prompt) => ({prompt,paperNumber:n,material:{from:1,to:2,kind:'新闻'}});
const sample = (year,month,level,set=1) => ({
  id:[year,month,level,set].join('-'),exam:{year,month,set},level:'CET-'+level,
  type:'整卷模拟',collection:level===6?'六级真题':'四级真题',
  questions:[question(1,'What happened in June?'),question(2,'What do we know about the market since 2018?')]
});

test('四、六级与年份不能被当作月份，日期与考级必须同时匹配',()=>{
  const six=sample(2025,6,6),rows=[sample(2025,12,6),six,sample(2025,6,4),sample(2026,12,6)];
  const find=search=>listeningResults(rows,{search}).map(x=>x.l);
  for(const search of ['２０２５年六月ＣＥＴ－６第一套','2025 06 六级','2025-6 六级 第一套','2025年6月 6级']) {
    assert.deepEqual(find(search),[six]);
  }
  assert.deepEqual(find('四级 2025年4月'),[]);
  assert.deepEqual(find('2026年六月'),[]);
  assert.deepEqual(find('2025 六级 第二套'),[]);
  assert.deepEqual(find('2018年'),[]);
  assert.deepEqual(find('2025年13月'),[]);
  assert.deepEqual(rows.map(x=>x.exam.month),[12,6,6,12]);
});

test('指定题号与题干合并查找，筛选材料时只列一次，未知或冲突题号不退回整库',()=>{
  const rows=[sample(2025,6,4)];
  for (const search of ['Q2','第 2 题','Question 02','ｑ２','2025年6月 四级 第2题 market','since 2018']) {
    const hits=listeningResults(rows,{search});
    assert.equal(hits.length,1,search);
    assert.equal(hits[0].index,1,search);
    assert.equal(hits[0].prompt,rows[0].questions[1].prompt);
  }
  for (const search of ['Q0','Q26','Q2 Q1','第1题 market','第99题']) assert.deepEqual(listeningResults(rows,{search}),[]);
  assert.equal(listeningResults(rows,{material:'新闻'})[0].index,0);
  assert.equal(listeningResults(rows,{search:'what',material:'新闻'}).length,1);
  assert.equal(listeningResults(rows,{search:'market',material:'对话'}).length,0);
  assert.equal(listeningResults(rows,{type:'短篇新闻'}).length,0);
  assert.equal(listeningResults(rows,{group:'六级真题'}).length,0);
  assert.equal(listeningResults(rows)[0].index,undefined);
});

test('短篇新闻继承同卷考期，显示原题号；独立素材仍支持英文关键词',()=>{
  const paper=sample(2020,12,4);
  const clip={id:'clip',parentPaperId:paper.id,level:'CET-4',type:'短篇新闻',
    title:'珍珠',questions:[{prompt:'What happened?',originalNumber:5}]};
  const other={id:'other',title:'Working Holiday',questions:[]};
  const rows=[clip,paper,other];
  assert.equal(listeningResults(rows,{search:'2020年12月 四级 第5题'})[0].index,0);
  assert.deepEqual(listeningResults(rows,{search:'2020年1月 四级'}),[]);
  assert.equal(listeningResults(rows,{search:'holiday'})[0].l,other);
});

test('材料定位跳过完整答题说明，保留正文中的关键词和相连的报幕',()=>{
  const first=question(1,'What is it?'),second=question(2,'When?');
  first.evidence=['3'];second.evidence=['4'];
  const sentences=['Section B.','Directions.',
    'Then, mark the corresponding letter on answer sheet 1 with a single line through the centre.',
    'I lost my answer sheet in the library.', 'I looked for it the next day.']
    .map((en,i)=>({en,id:String(i),start:i,end:i+.7}));
  const lesson={questions:[first,second],sentences};
  assert.equal(materialStart(lesson,0),3);
  assert.equal(materialStart(lesson,1),3);
  assert.equal(materialStart(lesson,99),0);
  sentences[0].en='News.';sentences[1].en='Report two.';sentences[2].en='I lost my answer sheet.';
  assert.equal(materialStart(lesson,0),0);
  for(const s of sentences.slice(1)){s.start+=14;s.end+=14;}
  assert.equal(materialStart(lesson,1),1);
});

// 本地私有题库不提交至公开测试环境。具备源文件时逐题验证，不能只试第一篇。
const root=fileURLToPath(new URL('../',import.meta.url));
const available=existsSync(new URL('../private-content/five6/cet6-2025-06-1-full.json',import.meta.url));
test('完整题库逐卷查回自身，每一道材料入口均在上一题之后、依据之前', {skip:!available}, async()=>{
  const library=await createCatalog(root,true)(true);
  const full=library.lessons.filter(l=>l.exam);
  const expected=new Map([
    ['cet6-2022-12-1-full/9',463.73],['cet6-2025-06-2-full/9',478.16],
    ['cet6-2026-06-2-full/9',446.58],['cet4-2023-12-1-full/16',849.65],
    ['cet4-2022-09-1-full/3',171.14]
  ]);
  let groups=0;
  for (const l of full) {
    const {year,month,set}=l.exam;
    const search=year+'年'+month+'月 '+l.level+' 第'+set+'套';
    const rows=listeningResults(library.study,{search,type:l.type});
    assert.deepEqual(rows.map(x=>x.l.id),[l.id],search);
    const entries=new Map();
    for (const [i,q] of l.questions.entries()) {
      const {from}=q.material;
      const start=l.sentences[materialStart(l,i)];
      const key=l.id+'/'+from;
      if (i+1===from) {
        entries.set(from,start.id);groups++;
        if (expected.has(key)) {
          assert.equal(start.start,expected.get(key),key);expected.delete(key);
        }
      }
      assert.equal(start.id,entries.get(from),key);
      assert.ok(start.start>=(from===1?0:l.questions[from-2].promptAudio.end),key);
      assert.ok(start.start<l.questions[from-1].promptAudio.start,key);
      assert.ok(q.evidence.every(id=>l.sentences.find(s=>s.id===id).start>=start.start),key);
      assert.doesNotMatch(start.en,/^(?:(?:section\s+)?[ABC]\.|directions\b|news\.|question\s+\d+)/i);
    }
  }
  assert.equal(expected.size,0);
  assert.ok(full.length>=43&&groups>=323);
  assert.equal(materialTypes.reduce((n,material)=>n+listeningResults(library.study,{material}).length,0),groups);
  const hit=listeningResults(library.study,{search:'2025年6月 六级 Bostonians'});
  assert.deepEqual(hit.map(row=>[row.l.id,row.index]),[['cet6-2025-06-1-full',22]]);
});
