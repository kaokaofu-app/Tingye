import test from 'node:test';
import assert from 'node:assert/strict';
import {pbkdf2Sync,createDecipheriv} from 'node:crypto';
import {requireBackupCrypto,encryptedBackup,encryptBackup,decryptBackup} from '../public/backup-envelope.mjs';
import {validData,emptyData,STUDY} from '../public/study-schema.mjs';
import {exportStudy,previewStudy,applyStudy} from '../public/study-transfer.js';

// 只在测试内使用的合成文本，不是可复用的密码。开头、结尾空格也是密码的一部分。
const pass = '  演示练习🔐e\u0301-2026  ';
const note = '在原文里听到的关键词，résumé';
const sample = new Blob([JSON.stringify({note})],{type:'application/json'});
const read = async blob => Buffer.from(await blob.arrayBuffer());
const limit = 16 * 1024 * 1024;
const lesson = 'cet4-2020-12-1-full';
const unit = {id:lesson,from:3};

function withGlobal(t,name,value) {
  const prior = Object.getOwnPropertyDescriptor(globalThis,name);
  Object.defineProperty(globalThis,name,{value,configurable:true});
  t.after(()=>{if(prior)Object.defineProperty(globalThis,name,prior);else delete globalThis[name];});
}
function storage(t) {
  const map = new Map();
  withGlobal(t,'localStorage',{
    get length(){return map.size;},key:i=>[...map.keys()][i]??null,getItem:k=>map.get(k)??null,
    setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)
  });
  return {write:obj=>map.set(STUDY,JSON.stringify(obj)),read:()=>JSON.parse(map.get(STUDY))};
}
test('固定二进制头及全部关联数据可用独立的 Node 密码接口复核',async()=>{
  const file = await encryptBackup(sample,pass);
  const out = await read(file);
  assert.equal(file.type,'application/octet-stream');
  assert.equal(out.length,sample.size+64);
  assert.equal(out.subarray(0,8).toString(),'TYBK-GCM');
  assert.deepEqual([...out.subarray(8,12)],[1,1,1,16]);
  assert.equal(out.readUInt32BE(12),600000);
  assert.equal(out.readUInt32BE(16),sample.size);
  assert(!out.includes(Buffer.from(note)));
  assert(!out.includes(Buffer.from(pass)));
  const key = pbkdf2Sync(pass,out.subarray(20,36),600000,32,'sha256');
  const decipher = createDecipheriv('aes-256-gcm',key,out.subarray(36,48));
  decipher.setAAD(out.subarray(0,48));
  decipher.setAuthTag(out.subarray(-16));
  assert.deepEqual(Buffer.concat([decipher.update(out.subarray(48,-16)),decipher.final()]),await read(sample));
});

test('同一份文件两次导出独立随机，改名后仍按内容识别',async()=>{
  const [first,second] = await Promise.all([encryptBackup(sample,pass),encryptBackup(sample,pass)]);
  const a=await read(first),b=await read(second);
  for(const [start,end] of [[20,36],[36,48],[48,a.length]])assert.notDeepEqual(a.subarray(start,end),b.subarray(start,end));
  assert.equal(await encryptedBackup(sample),false);
  assert.equal(await encryptedBackup(new File([a],'changed.json')),true);
  assert.deepEqual(await read(await decryptBackup(first,pass)),await read(sample));
  await assert.rejects(encryptedBackup(new File([sample],'damaged.TYBAK')),/格式有误/);
});

test('密码严格匹配 UTF-8，不删除空格或自动归一化，盐、IV、密文及标签篡改均拒绝',async()=>{
  const file = await encryptBackup(sample,pass);
  for(const word of [pass.trim(),pass.normalize('NFC')])await assert.rejects(decryptBackup(file,word),/密码不正确/);
  const content = await read(file);
  for(const i of [20,36,48,content.length-1]){
    const copy=Buffer.from(content);
    copy[i]^=1;
    await assert.rejects(decryptBackup(new Blob([copy]),pass),/密码不正确/);
  }
});

test('拒绝未知版本、算法、轮数、标签长度和截断，不执行昂贵的密钥派生',async t=>{
  const content = await read(await encryptBackup(sample,pass));
  let calls=0;
  const stop=()=>{calls++;throw Error();};
  withGlobal(t,'crypto',{getRandomValues:stop,subtle:{importKey:stop,deriveKey:stop,encrypt:stop,decrypt:stop}});
  for(const i of [0,8,9,10,11,12,15,16,19]){
    const copy=Buffer.from(content);copy[i]^=255;
    const file=new File([copy],'bad.tybak');
    await assert.rejects(encryptedBackup(file),/格式有误|版本/);
    await assert.rejects(decryptBackup(file,pass),/格式有误|版本/);
  }
  for(const cut of [8,47,48,64,content.length-1]){
    const file=new File([content.subarray(0,cut)],'bad.tybak');
    await assert.rejects(encryptedBackup(file),/格式有误/);
    await assert.rejects(decryptBackup(file,pass),/格式有误/);
  }
  assert.equal(calls,0);
});

test('尺寸初检先于文件读取，解锁重新校验实际内容',async()=>{
  let calls=0;
  const file={size:limit+65,slice(){calls++;},arrayBuffer(){calls++;}};
  await assert.rejects(encryptedBackup(file),/16 MB/);
  await assert.rejects(encryptBackup({...file,size:limit+1},pass),/16 MB/);
  await assert.rejects(decryptBackup(file,pass),/16 MB/);
  assert.equal(calls,0);
  await assert.rejects(encryptedBackup(new Blob([])),/选择/);
  const encrypted=await encryptBackup(sample,pass);
  const changed={size:encrypted.size,slice:(...args)=>encrypted.slice(...args),arrayBuffer:()=>sample.arrayBuffer()};
  assert.equal(await encryptedBackup(changed),true);
  await assert.rejects(decryptBackup(changed,pass),/格式有误/);
});

test('16 MiB 边界可往返，超出一个字节就拒绝',async()=>{
  const bytes=new Uint8Array(limit);
  bytes[0]=1;bytes[limit-1]=255;
  const file=await encryptBackup(new Blob([bytes]),'📝'.repeat(12));
  assert.equal(await encryptedBackup(file),true);
  const restored=await decryptBackup(file,'📝'.repeat(12));
  assert.deepEqual(new Uint8Array(await restored.arrayBuffer()),bytes);
  await assert.rejects(encryptedBackup(new Blob([file,'!'])),/16 MB/);
});

test('非法密码、不可用 Web Crypto 或非安全上下文都不会降级为明文',async t=>{
  for(const secret of ['',null,' '.repeat(20),'🐦'.repeat(11),'\ud800'.repeat(16),'a'.repeat(257)]){
    await assert.rejects(encryptBackup(sample,secret),/密码/);
  }
  const encrypted=await encryptBackup(sample,'📝'.repeat(256));
  withGlobal(t,'isSecureContext',false);
  await assert.rejects(decryptBackup(encrypted,pass),/HTTPS/);
  await assert.rejects(encryptBackup(sample,pass),/HTTPS/);
  assert.equal(await encryptedBackup(sample),false);
  assert.equal(await encryptedBackup(encrypted),true);
  Object.defineProperty(globalThis,'isSecureContext',{value:true,configurable:true});
  withGlobal(t,'crypto',{});
  assert.throws(requireBackupCrypto,/HTTPS/);
});

test('解密不代替 JSON 版本、字段和校验码检查，必须明确确认后才能写入',async t=>{
  const db=storage(t);
  db.write({lastLesson:lesson,prefs:{lastUnit:unit,apiKey:'exclude-secret'},lessons:{[lesson]:{position:160,index:2,notes:{s2:note}}}});
  const exported=await exportStudy();
  const body=JSON.parse(await exported.blob.text());
  assert.deepEqual(body.data.lastUnit,unit);
  assert(!JSON.stringify(body).includes('exclude-secret'));
  const cipher=await encryptBackup(exported.blob,pass);
  db.write({prefs:{volume:0.4}});
  const preview=await previewStudy(await decryptBackup(cipher,pass));
  await assert.rejects(applyStudy(preview),/确认导入/);
  assert.deepEqual(db.read(),{prefs:{volume:0.4}});
  await applyStudy(preview,{confirmed:true});
  assert.deepEqual(db.read().prefs,{volume:0.4,lastUnit:unit});
  assert.equal(db.read().lastLesson,lesson);
  assert.equal(db.read().lessons[lesson].notes.s2,note);
  assert.equal((await previewStudy(exported.blob)).canApply,false);
  body.data.lastUnit.from=4;
  const corrupted=await encryptBackup(new Blob([JSON.stringify(body)]),pass);
  await assert.rejects(previewStudy(await decryptBackup(corrupted,pass)),/内容有误/);
});

test('分篇必须限定在上次整卷的 1 至 25 题，旧版和无分篇兼容',()=>{
  const data={...emptyData(),lastLesson:lesson,lessons:{[lesson]:{position:32}}};
  assert(validData(data));
  for(const lastUnit of [null,{id:lesson,from:1},{id:lesson,from:25}])assert(validData({...data,lastUnit}));
  for(const lastUnit of [0,[],{},'3',{id:lesson},...['3',0,26,3.5,null].map(from=>({id:lesson,from})),
    {...unit,id:'cet4-2020-12-2-full'},{...unit,secret:true}]){
    assert.equal(validData({...data,lastUnit}),false);
  }
  assert(!validData({...emptyData(),lastUnit:unit}));
  const id='lesson-1';
  assert(!validData({...emptyData(),lastLesson:id,lessons:{[id]:{position:1}},lastUnit:{id,from:2}}));
});

test('本机已有进度时不挪动分篇，旧备份迁入空设备清理过时指针',async t=>{
  const db=storage(t);
  const src={lastLesson:lesson,prefs:{lastUnit:unit},lessons:{[lesson]:{position:40,notes:{a:note}}}};
  db.write(src);
  const file=await exportStudy();
  const local={...unit,from:7};
  db.write({lastLesson:lesson,prefs:{lastUnit:local},lessons:{[lesson]:{position:280}}});
  await applyStudy(await previewStudy(file.blob),{confirmed:true});
  assert.deepEqual(db.read().prefs.lastUnit,local);
  assert.equal(db.read().lessons[lesson].position,280);
  db.write({...src,prefs:{lastUnit:null}});
  const legacy=await exportStudy();
  assert(!Object.hasOwn(JSON.parse(await legacy.blob.text()).data,'lastUnit'));
  db.write({prefs:{lastUnit:local,volume:0.7},lessons:{[lesson]:{position:0}}});
  await applyStudy(await previewStudy(legacy.blob),{confirmed:true});
  assert.deepEqual(db.read().prefs,{lastUnit:null,volume:0.7});
});
