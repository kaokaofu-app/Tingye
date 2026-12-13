import test from 'node:test';
import assert from 'node:assert/strict';
import {articleHits,paginateArticle,pdfParagraphs} from '../public/local-reader.js';

test('本地精读按段分页，保留标点、顺序和完整单词',()=>{
  const sentence='Word-by-word, we’re reading. ';
  const pages=paginateArticle(sentence.repeat(224)+'\r\n\r\nLast\tline.\fEnd.');
  assert.ok(pages.length>1);
  assert.equal(pages.flat().join(' '),sentence.repeat(224)+'Last line. End.');
  assert.ok(pages.every(page=>page.length<=32&&page.join('').length<=2000));
  assert.equal(paginateArticle('a\n'.repeat(32*300)).length,300);
  assert.throws(()=>paginateArticle('a\n'.repeat(32*300+1)),/300 页/);
});

test('本地文章拒绝空白、超长连续文字、二进制及过量 UTF-8 字节',()=>{
  assert.throws(()=>paginateArticle(' \r\n '),/粘贴/);
  assert.throws(()=>paginateArticle('x'.repeat(2001)),/连续文字/);
  assert.throws(()=>paginateArticle('abc\0xx'),/不可读/);
  assert.throws(()=>paginateArticle('中'.repeat(350000)),/1 MB/);
  assert.throws(()=>paginateArticle('X'+'\n'.repeat(30000)),/行数/);
});

test('查找按原文字符处理特殊符号，不执行表达式，跨词并定位正确段落',()=>{
  assert.deepEqual(articleHits(['<tag>','🤔 A+b? A+B?'], 'a+b?'),[
    {row:1,start:3,end:7},{row:1,start:8,end:12},
  ]);
  assert.deepEqual(articleHits(['a new word.'],'NEW WORD'),[{row:0,start:2,end:10}]);
  assert.deepEqual(articleHits(['abc'],'.*'),[]);
  assert.deepEqual(articleHits(['abc'],''),[]);
});

test('PDF 文本按字形间距合词、换行、分段，忽略没有内容的项',()=>{
  const glyph=(str,x,y,width=10,hasEOL=true)=>({str,transform:[1,0,0,1,x,y],height:10,width,hasEOL});
  const content=[
    {type:'beginMarkedContent'},glyph('Air',10,700,10,false),glyph('line',20,700,12,false),
    glyph('tickets',35,700),glyph('sold out.',10,688),glyph('New paragraph.',10,658),
    glyph('Final column.',310,700),
  ];
  assert.deepEqual(pdfParagraphs(content),['Airline tickets sold out.','New paragraph.','Final column.']);
  assert.deepEqual(pdfParagraphs([{type:'image'},glyph('  ',10,0)]),[]);
});
