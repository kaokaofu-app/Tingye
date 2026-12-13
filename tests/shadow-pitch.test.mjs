import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {pitchRate,pitchBytes,pitchContour,slicePitch,pauseCount} from '../public/shadow-wave.js';
import {listeningUnits} from '../public/listening-session.js';
import {createCatalog} from '../service/library.mjs';

// 仅合成内存中的数值，不启用音频输出或物理设备。
function tone(from,to=from,gain=.3){
  let phase=0;
  return Float32Array.from({length:8000},(_,i)=>{
    phase+=Math.PI*2*(from+(to-from)*i/8000)/8000;
    return gain*Math.sin(phase);
  });
}

test('8 kHz 两种采样格式提取一致，基线消除音域差异而保留音高方向',()=>{
  const lower=pitchBytes(tone(150),8000),higher=pitchBytes(tone(300),8000);
  assert.equal(lower.length,pitchRate);
  assert.deepEqual(lower,pitchBytes(Int16Array.from(tone(150),x=>Math.round(x*32768)),8000));
  assert.equal(higher[0]-lower[0],72);
  assert.equal(pitchContour(lower).path,pitchContour(higher).path);
  const rise=pitchBytes(tone(150,230),8000),fall=pitchBytes(tone(230,150),8000);
  assert.ok(rise[0]<rise.at(-1)&&fall[0]>fall.at(-1));
  assert.notEqual(pitchContour(rise).path,pitchContour(fall).path);
  assert.throws(()=>pitchBytes([],44100),RangeError);
});

test('静音、微弱信号、低频嗡声、白噪声、极短片段均不反馈语调',()=>{
  let seed=321;
  const noise=Float32Array.from({length:8000},()=>((seed=seed*16807%2147483647)/2147483647)-.5);
  for(const audio of [new Float32Array(8000),noise,tone(180,190,.001),tone(50),tone(160).subarray(0,900)]){
    assert.equal(pitchContour(pitchBytes(audio,8000)),null);
  }
  assert.equal(pitchContour(Uint8Array.of(0,180,0,185,0,181,0,182,0)),null);
  assert.equal(pitchContour(Uint8Array.of(255,255,255,255)),null);
});

test('绝对时间切片在临界值不重叠，等待时间不进入语调，空白处与大跳处断线',()=>{
  const input=Uint8Array.of(0,0,92,93,0,101,102,180,181,0,0);
  const a=slicePitch(input,0,.28125),b=slicePitch(input,.28125,input.length/16);
  assert.deepEqual([...a,...b],[...input]);
  assert.equal(slicePitch(input,-1,1),null);
  assert.equal(slicePitch(input,.1,1),null);
  const shape=pitchContour(input);
  assert.equal(shape.from,2/11);
  assert.equal(shape.to,9/11);
  assert.equal(shape.path.split('M').length-1,3);
  assert.equal(shape.path,pitchContour(input.subarray(2,9)).path);
});

test('停顿按句内连续低音量估计，忽略前后空白、音高缺口与短暂停顿，按倍速折算',()=>{
  const all={from:0,to:1},peaks=new Uint8Array(125).fill(72,25,100);
  peaks.fill(0,40,54);
  assert.equal(pauseCount(peaks,all),0);
  peaks[54]=0;
  assert.equal(pauseCount(peaks,all),1);
  assert.equal(pauseCount(peaks,all,1.25),0);
  assert.equal(pauseCount(peaks,null),null);
  assert.equal(pauseCount(new Uint8Array(12),all),null);
});

const local=new URL('../service/shadow-pitch.json',import.meta.url);
test('原声数据只含当前课库，逐条验证时长与可用点，低可信片段保留空白',
  {skip:!existsSync(local)},async t=>{
    const records=JSON.parse(readFileSync(local,'utf8'));
    const root=fileURLToPath(new URL('../',import.meta.url));
    const library=await createCatalog(root,true)(!existsSync(new URL('../published-papers/',import.meta.url)));
    assert.deepEqual(Object.keys(records).sort(),library.lessons.map(l=>l.id).sort());
    let bytes=0,units=0,usable=0,voiced=0;
    for(const l of library.lessons){
      const values=Buffer.from(records[l.id],'base64');
      assert.ok(Math.abs(values.length-pitchRate*l.audio.duration)<1.4,l.id);
      assert.ok(values.some(Boolean)&&values.every(n=>n===0||n>=10&&n<=192),l.id);
      bytes+=values.length;
      voiced+=values.filter(Boolean).length;
      for(const unit of listeningUnits(l,true)){
        const curve=pitchContour(slicePitch(values,unit.start,unit.end));
        if(curve){
          assert.ok(curve.from>=0&&curve.from<curve.to&&curve.to<=1);
          assert.ok(curve.path.startsWith('M0.0 ')&&!curve.path.includes('NaN'));
          usable++;
        }
        units++;
      }
    }
    t.diagnostic(JSON.stringify({tracks:library.lessons.length,bytes,voiced,units,usable}));
  });
