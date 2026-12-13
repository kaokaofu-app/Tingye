import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {peakBytes,peakRate,slicePeaks} from '../public/shadow-wave.js';
import {wavePath} from '../public/shadow-compare.js';
import {listeningUnits} from '../public/listening-session.js';
import {createCatalog} from '../service/library.mjs';

test('题库 PCM 与跟读浮点采样共用 20 ms 峰值，保留不足一格的尾音',()=>{
  assert.equal(peakRate,50);
  const audio=new Int16Array(481);
  audio[0]=-32768;audio[159]=300;audio[160]=-16384;audio[480]=8192;
  assert.deepEqual([...peakBytes(audio,8000)],[255,128,0,64]);
  const recorded=Float32Array.from(audio,x=>x/32768);
  assert.deepEqual(peakBytes(recorded,8000),peakBytes(audio,8000));
  assert.deepEqual([...peakBytes(new Float32Array([1.1,-1.2]),8000)],[255]);
  assert.throws(()=>peakBytes(audio,0),RangeError);
});

test('切片时间仍使用原卷秒数，浮点舍入不可把前后两格带进来',()=>{
  const samples=Uint8Array.from({length:100},(_,i)=>i);
  assert.deepEqual([...slicePeaks(samples,.58,.7)],[29,30,31,32,33,34]);
  assert.deepEqual([...slicePeaks(samples,.59,.71)],[29,30,31,32,33,34,35]);
  for(const [start,end] of [[-1,1],[2,3],[1,1],[1,2.1],[NaN,1],[1,Infinity]]){
    assert.equal(slicePeaks(samples,start,end),null);
  }
});

test('同一时间刻度，较短的录音不拉到与原声等长，也不虚构音量',()=>{
  const samples=new Uint8Array(300).fill(128);
  const path=wavePath(samples),shorter=wavePath(samples,.5);
  assert.ok(path.length&&shorter.length);
  assert.equal(wavePath([]),'');
  const maximum=x=>Math.max(...[...x.matchAll(/M(\d+) /g)].map(m=>Number(m[1])));
  assert.ok(maximum(path)>590&&maximum(path)<=600);
  assert.ok(maximum(shorter)>290&&maximum(shorter)<=300);
  const silent=wavePath(new Uint8Array(200));
  assert.ok([...silent.matchAll(/v(\d+)/g)].every(m=>Number(m[1])===2));
});

const local=new URL('../service/shadow-peaks.json',import.meta.url);
test('完整题库的跟读波形可逐句和逐片段取用，不串卷、不超出原声边界',
  {skip:!existsSync(local)},async t=>{
    const peaks=JSON.parse(readFileSync(local,'utf8'));
    const root=fileURLToPath(new URL('../',import.meta.url));
    const library=await createCatalog(root,true)(!existsSync(new URL('../published-papers/',import.meta.url)));
    assert.deepEqual(Object.keys(peaks).sort(),library.lessons.map(l=>l.id).sort());
    let bytes=0,units=0;
    for(const l of library.lessons){
      const data=Buffer.from(peaks[l.id],'base64');
      assert.ok(Math.abs(data.length/peakRate-l.audio.duration)<.04,l.id);
      assert.ok(data.some(Boolean),l.id);
      bytes+=data.length;
      for(const unit of listeningUnits(l,true)){
        const part=slicePeaks(data,unit.start,unit.end);
        assert.ok(part?.length,l.id+' '+unit.line);
        assert.ok(Math.abs(part.length/peakRate-(unit.end-unit.start))<.041);
        units++;
      }
    }
    t.diagnostic(JSON.stringify({tracks:library.lessons.length,units,bytes}));
  });
