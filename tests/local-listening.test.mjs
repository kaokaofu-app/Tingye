import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {captionLimit,decodeCaptions,parseCaptions,fitCaptions,cueAt,localDictation,termPattern} from '../public/local-captions.mjs';

test('本机字幕处理不引入远端请求、HTML 渲染工具或用户数据持久化',()=>{
  const read=name=>readFileSync(new URL('../public/'+name,import.meta.url),'utf8');
  assert.match(read('vendor/captions-LICENSE.txt'),/MIT License[\s\S]*Rahim Alwer/);
  assert.doesNotMatch(read('vendor/captions.mjs'),/\b(?:fetch|eval|import)\(|\.innerHTML|createElement\(/);
  for(const name of ['local-listening.js','local-captions.mjs']){
    assert.doesNotMatch(read(name),/localStorage|sessionStorage|indexedDB|sendBeacon|WebSocket|XMLHttpRequest|fetch\(|speechSynthesis/);
  }
});

test('常见中英文字幕编码、BOM 以及空文件、异常文件和大小边界',()=>{
  assert.equal(decodeCaptions(Buffer.from('\ufeff中文 ABC')).text,'中文 ABC');
  assert.equal(decodeCaptions(Buffer.from('\ufeff中英','utf16le')).text,'中英');
  assert.equal(decodeCaptions(Uint8Array.of(0xc4,0xe3,0xba,0xc3)).text,'你好');
  assert.throws(()=>decodeCaptions(new Uint8Array()),/非空/);
  assert.throws(()=>decodeCaptions(new Uint8Array(captionLimit+1)),/2 MB/);
  assert.throws(()=>decodeCaptions(Uint8Array.of(1,0,2)),/编码/);
});

test('SRT 顺序校正、样式剥离、实体解码、合并双语段，保留重复词',async()=>{
  const result=await parseCaptions('\ufeff1\r\n00:00:01,5 --> 00:00:02,000\r\nSee you! 再见。\r\n\r\n'+
    '2\r\n00:00:00,020 --> 00:00:01,300\r\n<i>We</i> &amp; you, you!\r\n\r\n'+
    '3\r\n00:00:00,020 --> 00:00:01,300\r\n{\\an8}我们和你！\r\n','双语.SRT');
  assert.deepEqual(result,{merged:1,invalid:0,rows:[
    {start:.02,end:1.3,en:'We & you, you!',zh:'我们和你！'},
    {start:1.5,end:2,en:'See you!',zh:'再见。'}
  ]});
});

test('WebVTT 识别说话人、元数据、注释和时点，外部资源及样式均不加载',async()=>{
  const text=`WEBVTT - sample

NOTE 我是注释
00:00.000 --> 00:05.000
bad

STYLE
::cue { background: red }

example
00:00.125 --> 00:01.250 align:start
<v Mary><c.n>It&#39;s</c> <00:00.999>raining.<br>下雨了。

00:02.000 --> 00:03.500
<img src="file.png">You're welcome.`;
  const parsed=await parseCaptions(text,'vtt');
  assert.deepEqual(parsed.rows,[
    {start:.125,end:1.25,en:"It's raining.",zh:'下雨了。'},
    {start:2,end:3.5,en:"You're welcome.",zh:''}
  ]);
  assert.deepEqual([...parsed.rows[0].en.matchAll(termPattern)].map(m=>m[0]),["It's",'raining']);
});

test('坏段有计数，无有效句、缺少分段、输入过量和已取消均停止解析',async()=>{
  const invalid='1\n00:00:03,000 --> 00:00:02,999\nBad.';
  const valid='2\n00:00:00,500 --> 00:00:01,500\nGood.';
  const mixed=await parseCaptions(invalid+'\n\n'+valid,'srt');
  assert.equal(mixed.invalid,1);
  assert.equal(mixed.rows[0].en,'Good.');
  await assert.rejects(parseCaptions(invalid,'srt'),/没有可播放/);
  await assert.rejects(parseCaptions(valid,'vtt'),/WEBVTT/);
  await assert.rejects(parseCaptions(valid+'\n'+valid,'srt'),/空行/);
  await assert.rejects(parseCaptions(valid+'x'.repeat(5100),'srt'),/过长/);
  await assert.rejects(parseCaptions((valid+'\n\n').repeat(11002),'srt'),/分段|字幕段/);
  const controller=new AbortController();
  const pending=parseCaptions((valid+'\n\n').repeat(600),'srt',controller.signal);
  controller.abort();await assert.rejects(pending,{name:'AbortError'});
});

test('真实时长剪裁、重叠、空白、整秒边界和无效音频',()=>{
  const parsed={rows:[{start:1,end:4},{start:2,end:3},{start:5,end:9},{start:8,end:10},{start:12,end:14}]};
  const {rows,trimmed,overlap,skipped}=fitCaptions(parsed,7);
  assert.equal(trimmed,1);assert.equal(overlap,1);assert.equal(skipped,2);
  assert.equal(rows.at(-1).end,7);
  assert.equal(parsed.rows[2].end,9);
  assert.deepEqual(cueAt(rows,.9),{current:-1,near:0,change:1});
  assert.deepEqual(cueAt(rows,1),{current:0,near:0,change:2});
  assert.deepEqual(cueAt(rows,2),{current:1,near:1,change:3});
  assert.deepEqual(cueAt(rows,3),{current:0,near:0,change:4});
  assert.equal(cueAt(rows,4.99).current,-1);
  assert.equal(cueAt(rows,7).current,-1);
  assert.throws(()=>fitCaptions(parsed,.5),/对齐/);
  assert.throws(()=>fitCaptions(parsed,NaN),/时长/);
});

test('仅本次听写自查，词形与漏词提示正确，标点大小写和弯引号不导致误判',()=>{
  assert.deepEqual(localDictation("I don't know.",'i DON’T know!'),[]);
  assert.deepEqual(localDictation('We are going home.','We going home'),[{kind:'missing',expected:'are'}]);
  assert.deepEqual(localDictation('We are going home.','We are walking home'),[{kind:'wrong',expected:'going',typed:'walking'}]);
  assert.deepEqual(localDictation('I can.','I can do'),[{kind:'extra',typed:'do'}]);
  assert.equal(localDictation('Go.','...'),null);
  assert.throws(()=>localDictation('Go.','yes '.repeat(501)),/太长/);
});
