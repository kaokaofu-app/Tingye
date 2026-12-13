import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseWordFile,previewWordImport,decodeWordFile} from '../public/word-import.js';
import {wordsCsv,mergeWords} from '../public/word-review.mjs';
import {selectAnkiWords,ankiText} from '../public/anki-export.mjs';

const parse=(text,opt)=>parseWordFile(Buffer.from(text),opt);
const preview=(text,current={},map)=>previewWordImport(parse(text),current,map);

test('听页 CSV 可往返带引号、逗号、换行和公式保护前缀的词条',()=>{
  const words=[
    {term:'take off',meaning:'脱下，起飞'},
    {term:'-ed',meaning:'=过去式, "变化" 的标记\n补充'},
    {term:'A+B',meaning:'@符号'},
    {term:"I'm",meaning:"我是"}
  ];
  const table=parse(wordsCsv(words));
  assert.equal(table.header,true);
  assert.equal(table.separator,'comma');
  assert.deepEqual(previewWordImport(table,{}).entries,words);
});

test('Anki TXT 安全还原转义字符并过滤独立的材料出处',async()=>{
  const words=[
    {term:'#include',meaning:'<图片> "示例" & [sound:test] {{Test}}'},
    {term:'read',meaning:'读书'},
  ];
  const rows=selectAnkiWords(words.map(w=>({...w,lessonTitle:'不应出现在释义中的材料'}))).rows;
  const result=preview(await ankiText(rows).text());
  assert.deepEqual(result.entries,words);
  const manual='#separator:Tab\n#columns:Back\tFront\n#html:true\n<div>甲&amp;乙<br>丙&#x3002;<img src="http://invalid"></div>\t<b>Test</b>';
  assert.deepEqual(preview(manual).entries,[{term:'Test',meaning:'甲&乙\n丙。'}]);
});

test('识别有标题的乱序多列、无标题的两列和中文在前的反序列',()=>{
  const table=parse('编号,释义,单词,日期\r1,"书,书籍",book,2024\r2,人,person,2025');
  assert.deepEqual([table.header,table.term,table.meaning],[true,2,1]);
  assert.equal(previewWordImport(table,{}).entries[0].meaning,'书,书籍');
  assert.deepEqual(preview('词表\tvocabulary\n陪伴\tkeep company').entries[0],{term:'vocabulary',meaning:'词表'});
  assert.deepEqual(preview('word\t单词\nbook\t书').entries[0],{term:'word',meaning:'单词'});
  assert.deepEqual(preview('give up  放弃\ntake away  带走').entries[0],{term:'give up',meaning:'放弃'});
  assert.equal(parse('word;definition\npaper;试纸,论文').separator,'semicolon');
  assert.equal(parse('abc;hello, sir\ntest;good, ok').separator,'semicolon');
  assert.equal(parse('abc,hello; sir\ntest,good; ok').separator,'comma');
  assert.equal(parse('apple 苹果,水果\ndog 狗,小狗').separator,'space');
  assert.equal(parse('sep=|\nletter|字母').separator,'pipe');
});

test('手动切换表头、分隔符和列映射，无有效列时不会提交',()=>{
  const text='A|B|C\n1|音标|word\n2|释义|test';
  const table=parse(text,{separator:'pipe'});
  assert.equal(table.header,false);
  assert.deepEqual(previewWordImport(table,{},{header:true,term:2,meaning:1}).entries,[
    {term:'word',meaning:'音标'},{term:'test',meaning:'释义'}
  ]);
  assert.throws(()=>previewWordImport(table,{},{term:1,meaning:1}),/不同/);
  assert.throws(()=>previewWordImport(table,{},{term:10}),/有效/);
  assert.throws(()=>parse('单列\n单列'),/两列/);
});

test('严格读取 UTF-8 BOM、GB18030 与 UTF-16 BOM，二进制和截断字节不能静默替换',()=>{
  const text='word\t中文';
  const gb=Buffer.concat([Buffer.from('word\t'),Buffer.from('d6d0cec4','hex')]);
  assert.deepEqual(decodeWordFile(gb),{encoding:'gb18030',text});
  assert.equal(decodeWordFile(Buffer.from('\ufeff'+text)).text,text);
  const u16=Buffer.from('\ufeff'+text,'utf16le');
  assert.deepEqual(decodeWordFile(u16),{encoding:'utf-16le',text});
  assert.deepEqual(decodeWordFile(u16.swap16()),{encoding:'utf-16be',text});
  assert.throws(()=>parseWordFile(gb,{encoding:'utf-8'}),/编码/);
  assert.throws(()=>parseWordFile(Buffer.from([255])),/编码/);
  assert.throws(()=>parse('book,\0词'),/不可读/);
});

test('重复、列缺失、超长及危险值在预览时可见，旧数据和复习排程不变',()=>{
  const current={read:{term:'Read',meaning:'阅读',review:{reps:12}}};
  const text=[
    'word,meaning',' READ ,新释义','word,单词','Word,新义','e\u0301,甲','é,乙',
    'bad','extra,一,二','empty,','bad,'+'长'.repeat(241),'a'.repeat(121)+',长',
    '__proto__,污染','constructor,保留','prototype,保留','"a\nb",换行','x, =1+1','@test,公式','＝test,公式'
  ].join('\n');
  const result=preview(text,current);
  assert.deepEqual(result.entries,[{term:'word',meaning:'单词'},{term:'e\u0301',meaning:'甲'}]);
  assert.equal(result.skipped,15);
  assert.equal(result.issues.find(i=>i.reason==='文件内重复').count,2);
  assert.equal(result.issues.find(i=>i.reason==='疑似电子表格公式').count,3);
  const concurrent={...current,word:{term:'WORD',meaning:'另一页新建',review:{reps:4}}};
  const changed=mergeWords(concurrent,result.entries);
  assert.equal(changed.added,1);
  assert.equal(changed.skipped,1);
  assert.equal(changed.next.read,current.read);
  assert.equal(changed.next.word,concurrent.word);
  assert.equal(Object.keys(current).length,1);
});

test('缺失引号、额外记录、过多列或超大文件都不给出部分导入',()=>{
  assert.throws(()=>parse('word,meaning\nfoo,"未闭合\nbar,另一个'),/引号/);
  assert.throws(()=>parse('',{}),/为空/);
  assert.throws(()=>parseWordFile(new Uint8Array(4*1024*1024+1)),/4 MB/);
  const data=Array.from({length:5000},(_,i)=>'word'+i+'\t释义').join('\n');
  assert.equal(preview('word\tmeaning\n'+data).entries.length,5000);
  assert.throws(()=>preview(data+'\nextra\t越界'),/5,000/);
  assert.equal(preview('自定义列一\t自定义列二\n'+data,{},{header:true}).entries.length,5000);
  assert.throws(()=>parse('word,meaning\n'+('field,'.repeat(32)+'last')),/32/);
  assert.throws(()=>parse('word,meaning\n'+','.repeat(200000)),/分隔符过多/);
});
