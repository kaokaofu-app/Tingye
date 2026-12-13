import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {gunzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {checkWriting} from '../public/vendor/harper-worker.mjs';
import {explainWritingIssue,replaceWritingText} from '../public/writing-check.js';

const asset=name=>readFileSync(new URL('../public/vendor/'+name,import.meta.url));
const bytes=gunzipSync(asset('harper.wasm.gz'));
const path='/vendor/harper.wasm?v=ABC12';
test('校对器只使用静态线程，压缩后仍是已核对的原始二进制，许可与依赖声明齐全',()=>{
  assert.equal(createHash('sha256').update(bytes).digest('hex'),'af3652cd616d5c1b7833c3cafb4879b613474f8efc0f4b548296e5b1bdd77ece');
  assert.doesNotMatch(asset('harper-worker.mjs').toString(),/new (?:Worker|Blob|Function)\(|\beval\(|createObjectURL\(|\bimport\(/);
  const license=asset('harper-LICENSE.txt').toString();
  for(const name of ['Automattic','Apache','p-lazy','p-memoize','mimic-fn','Sindre Sorhus'])assert.ok(license.includes(name));
});
test('真实 Wasm 只访问同源二进制，保留中英文与表情的位置，识别拼写、重复、主谓与冠词',async t=>{
  const origin='https://local.invalid',requested=[];
  const previous=Object.getOwnPropertyDescriptor(globalThis,'location');
  globalThis.location=new URL(origin+'/vendor/harper-worker.mjs');
  t.after(()=>{if(previous)Object.defineProperty(globalThis,'location',previous);else delete globalThis.location;});
  t.mock.method(globalThis,'fetch',async url=>{
    requested.push(String(url));
    return new Response(bytes,{headers:{'Content-Type':'application/wasm'}});
  });
  for(const bad of ['https://untrusted.invalid/vendor/harper.wasm','/vendor/harper.wasm?content=bad','/api/submit','/vendor/harper.wasm#fragment']){
    await assert.rejects(checkWriting('This is a test.',bad));
  }
  for(const text of ['纯中文','',null,'a'.repeat(24001)])await assert.rejects(checkWriting(text,path));
  assert.deepEqual(requested,[]);
  const sentence='😄 中文。 This is teh best way to lern English. I have a apple. She go to school every day. It is is beautiful.';
  const result=await checkWriting(sentence,path);
  for(const [from,to] of [['teh','the'],['lern','learn'],['a','an'],['go','goes'],['is is','is']]){
    const issue=result.items.find(item=>item.original===from);
    assert.ok(issue?.fixes.includes(to),JSON.stringify(issue));
    assert.equal(sentence.slice(issue.start,issue.end),from);
    const info=explainWritingIssue(issue,sentence);
    assert.ok(info.title&&info.hint);
    if(from==='a')assert.equal(info.title,'不定冠词');
    if(from==='teh')assert.equal(info.before,'This is ');
  }
  assert.equal(result.more,false);
  const long=await checkWriting('This is teh story. '.repeat(76),path);
  assert.equal(long.items.length,64);assert.equal(long.more,true);
  assert.equal((await checkWriting('I like reading.',path)).items.length,0);
  assert.deepEqual(requested,[origin+path]);
});
test('没有原生编辑命令时只派发一次输入，长度、旧位置和只读保护不影响原稿',()=>{
  const source='🌳 I have a book.';
  const edit=Object.assign(new EventTarget(),{
    value:source,maxLength:80,
    focus(){this.ownerDocument.activeElement=this;},ownerDocument:{},
    setSelectionRange(){},setRangeText(value,start,end){this.value=this.value.slice(0,start)+value+this.value.slice(end);}
  });
  let inputs=0;
  edit.addEventListener('input',()=>inputs++);
  const start=source.indexOf('book');
  const change=()=>replaceWritingText(edit,source,start,start+4,'pencil');
  assert.equal(change(),true);
  assert.equal(edit.value,'🌳 I have a pencil.');
  assert.equal(change(),false);
  const item={start,end:start+4,original:'book',fixes:['pencil']};
  assert.equal(explainWritingIssue(item,edit.value),null);
  assert.equal(explainWritingIssue({...item,start:-1},source),null);
  edit.value=source;edit.maxLength=source.length;
  assert.equal(change(),false);
  edit.maxLength=80;edit.readOnly=true;
  assert.equal(change(),false);
  assert.equal(edit.value,source);
  assert.equal(inputs,1);
});
