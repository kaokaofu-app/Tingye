import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pronunciationKey,pronunciationRecord} from '../public/pronunciation.mjs';

const data=JSON.parse(readFileSync(new URL('../public/vendor/pronunciation-v1.json',import.meta.url),'utf8'));
const ipas=key=>data.entries[key].map(raw=>pronunciationRecord(raw).parts.map(p=>p.text).join(''));

test('保留 CMU 原始音素、同形多读以及弱读约定',()=>{
  assert.deepEqual(data.entries.study,['S T AH1 D IY0']);
  assert.deepEqual(data.entries.read,['R EH1 D','R IY1 D']);
  assert.deepEqual(ipas('read'),['ɹɛd','ɹid']);
  assert.deepEqual(ipas('study'),['stʌdi']);
  assert.deepEqual(ipas('summer'),['sʌmɚ']);
  assert.deepEqual(ipas('world'),['wɝld']);
  assert.deepEqual(ipas('can'),['kæn','kən']);
  assert.deepEqual(ipas('studied'),['stʌdid']);
  assert.deepEqual(ipas('record'),['ɹəkɔɹd','ɹɛkɚd','ɹɪkɔɹd']);
});

test('直接读取重音位次，双元音占一个音节，同一词形的不同读法独立显示',()=>{
  const prof=pronunciationRecord(data.entries.university[0]);
  assert.deepEqual([prof.count,prof.primary,prof.secondary],[5,[3],[1]]);
  const weak=pronunciationRecord(data.entries.can[1]);
  assert.deepEqual([weak.count,weak.primary,weak.secondary],[1,[],[]]);
  const examples=pronunciationRecord('AH0 B AW1 T');
  assert.deepEqual([examples.count,examples.primary],[2,[2]]);
  assert.deepEqual(data.entries.interested.map(raw=>pronunciationRecord(raw).count),[3,3,4,4]);
  assert.deepEqual(data.entries.record.map(raw=>pronunciationRecord(raw).primary),[[2],[1],[2]]);
});

test('没有可靠标注或无法核对的词条必须留空',()=>{
  assert.equal(pronunciationKey(' STUDY '),'study');
  assert.equal(pronunciationKey('DON’T'),"don't");
  assert.equal(pronunciationKey('well‑known'),'well-known');
  for(const term of ['','gap year','<img>','3d','汉字','__proto__',null])assert.equal(pronunciationKey(term),'');
  for(const raw of ['',null,'S T AH D IY0','AH3','XXX','M','HH M','S1 IY0','AH0  T']){
    assert.equal(pronunciationRecord(raw),null,raw);
  }
  for(const term of ['hmm','mm','shh'])assert.equal(data.entries[term],undefined);
});

test('逐条复核所有音素及对应的重音数字，无丢失或错误合并',()=>{
  assert.equal(data.source,'CMUdict');
  assert.equal(data.version,1);
  assert.match(data.revision,/^[a-f0-9]{40}$/);
  const codes=new Set();
  for(const [key,rows] of Object.entries(data.entries)){
    assert.equal(pronunciationKey(key),key);
    assert.ok(rows.length>0&&rows.length<=8);
    assert.equal(new Set(rows).size,rows.length);
    for(const raw of rows){
      const record=pronunciationRecord(raw);
      assert.ok(record,key);
      const expected=raw.match(/\d/g);
      assert.equal(record.count,expected.length);
      assert.deepEqual(record.parts.filter(part=>part.stress).map(p=>p.stress),expected);
      for(const code of raw.split(' '))codes.add(code.replace(/[012]$/,''));
    }
  }
  assert.equal(codes.size,39);
});
