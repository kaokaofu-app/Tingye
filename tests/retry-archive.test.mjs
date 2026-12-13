import test,{afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {applyStudy,exportStudy,previewStudy} from '../public/study-transfer.js';
import {CURRENT_EXAM,STUDY,prefixes} from '../public/study-schema.mjs';

// 只用临时内存记录，绝不读取浏览器的真实词库或模考。
const previous=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
afterEach(()=>{
  if(previous)Object.defineProperty(globalThis,'localStorage',previous);
  else delete globalThis.localStorage;
});
function device(){
  const values=new Map();
  const storage={
    get length(){return values.size;},
    key:i=>[...values.keys()][i]??null,
    getItem:k=>values.get(k)??null,
    setItem:(k,v)=>values.set(k,v),
    removeItem:k=>values.delete(k),
    set:(k,v)=>values.set(k,JSON.stringify(v)),
    read:k=>JSON.parse(values.get(k)??'null')
  };
  Object.defineProperty(globalThis,'localStorage',{value:storage,configurable:true});
  return storage;
}
const paperId='practice-1',resultKey=prefixes.results+paperId;
const paper={id:paperId,exam:{minutes:1},audio:{src:'sample.mp3',duration:55},
  questions:[{options:['A','B']},{options:['C','D']}]};
const index={library:[paper]},yes={confirmed:true};
const active={id:'trial',paperId,status:'active',startedAt:0,endsAt:0,choices:[null,1]};
const result={id:'attempt',status:'done',paperId,choices:[0,1],finishedAt:1000};
function archive(record=result){
  const storage=device();
  storage.set(STUDY,{words:{first:{term:'first',meaning:'第一'}}});
  storage.set(resultKey,record);
  return storage;
}

test('旧卷下架或活动会话残缺时保留本机原件，提示后仍可导入学习记录',async()=>{
  archive();
  const {blob}=await exportStudy(index);
  for(const old of [{...active,paperId:'removed'},{...active,choices:[0]}, {status:'active'}]){
    const storage=device();
    storage.set(CURRENT_EXAM,old);
    const preview=await previewStudy(blob,index);
    assert.match(preview.warnings.join(' '),/旧模考/);
    await applyStudy(preview,yes);
    assert.deepEqual(storage.read(CURRENT_EXAM),old);
    assert.deepEqual(storage.read(resultKey),result);
    assert.equal(storage.read(STUDY).words.first.term,'first');
  }
});

test('有效模考在预览后才开始也必须阻止写入，题库未载入时保守处理',async()=>{
  archive();
  const {blob}=await exportStudy(index);
  const storage=device();
  storage.set(CURRENT_EXAM,{status:'active'});
  await assert.rejects(previewStudy(blob,{library:[]}),/模考/);
  const preview=await previewStudy(blob,index);
  storage.set(CURRENT_EXAM,active);
  await assert.rejects(previewStudy(blob,index),/模考进行中/);
  await assert.rejects(applyStudy(preview,yes),/模考进行中/);
  assert.equal(storage.length,1);
  assert.deepEqual(storage.read(CURRENT_EXAM),active);
});

test('已知试卷的题量或选项不符时双向提示，不污染新设备或更改原成绩',async()=>{
  for(const choices of [[null],[0,2]]){
    const old={...result,choices},origin=archive(old);
    const unverified=await exportStudy();
    const checked=await exportStudy(index);
    assert.equal(checked.counts.results,0);
    assert.match(checked.warnings.join(' '),/未写入备份/);
    assert.deepEqual(origin.read(resultKey),old);
    const target=device();
    const preview=await previewStudy(unverified.blob,index);
    assert.match(preview.warnings.join(' '),/不参与导入/);
    assert.equal(preview.added.results,0);
    await applyStudy(preview,yes);
    assert.equal(target.read(resultKey),null);
    assert.equal(target.read(STUDY).words.first.term,'first');
    assert.deepEqual(JSON.parse(await unverified.blob.text()).data.results[paperId],old);
  }
});

test('不同题库仍可携带旧模考成绩，明确说明当前版本无法显示',async()=>{
  archive();
  const other={library:[{...paper,id:'other'}]};
  const file=await exportStudy(other);
  assert.equal(file.counts.results,1);
  assert.match(file.warnings.join(' '),/找不到试卷/);
  const target=device();
  const preview=await previewStudy(file.blob,other);
  assert.match(preview.warnings.join(' '),/找不到试卷/);
  await applyStudy(preview,yes);
  assert.deepEqual(target.read(resultKey),result);
});

test('旧听写、草稿同句冲突双向保护，包括本机已主动清空的新草稿',async()=>{
  const old=prefixes.historical+'lesson.s1',draft=prefixes.drills+'dictation.lesson.s1';
  const history={text:'saved answer',correct:false},text={text:'local draft',values:[]};
  for(const [local,entry,incoming,row] of [
    [old,history,draft,text],
    [draft,text,old,history],
    [draft,{...text,text:''},old,history]
  ]){
    device().set(incoming,row);
    const file=await exportStudy(),target=device();
    target.set(local,entry);
    const preview=await previewStudy(file.blob);
    assert.match(preview.warnings.join(' '),/保留本机 1 句听写.*1 条/);
    assert.equal(preview.added.drills,0);
    assert.equal(preview.skipped.drills,1);
    assert.equal(preview.canApply,false);
    assert.deepEqual(target.read(local),entry);
    assert.equal(target.read(incoming),null);
  }
});

test('听写按课和原句共同定位，跨句、跨课和同句其他专项仍可恢复',async()=>{
  const history=prefixes.historical+'lesson.s1';
  const record={text:'local answer',correct:false};
  const text={text:'next draft',values:[]};
  const donor=device();
  donor.set(history,{text:'foreign',correct:true});
  donor.set(prefixes.drills+'dictation.lesson.s1',text);
  donor.set(prefixes.drills+'dictation.other.s1',text);
  donor.set(prefixes.drills+'dictation.lesson.s2',text);
  donor.set(prefixes.drills+'cloze.lesson.s1.normal',{text:'',values:['test']});
  const file=await exportStudy(),target=device();
  target.set(history,record);
  const preview=await previewStudy(file.blob);
  assert.match(preview.warnings.join(' '),/保留本机 1 句听写.*2 条/);
  assert.equal(preview.added.drills,3);
  assert.equal(preview.skipped.drills,2);
  await applyStudy(preview,yes);
  assert.equal(target.length,4);
  assert.deepEqual(target.read(history),record);
  assert.equal(target.read(prefixes.drills+'dictation.lesson.s1'),null);
  assert.deepEqual(target.read(prefixes.drills+'dictation.other.s1'),text);
  assert.deepEqual(target.read(prefixes.drills+'dictation.lesson.s2'),text);
  assert.deepEqual(target.read(prefixes.drills+'cloze.lesson.s1.normal'),{text:'',values:['test']});
});

test('预览后其他窗口第一次写入同句旧听写，确认前中止并要求重新核对',async()=>{
  const key=prefixes.drills+'dictation.lesson.s1',history=prefixes.historical+'lesson.s1';
  device().set(key,{text:'incoming',values:[]});
  const file=await exportStudy(),target=device(),preview=await previewStudy(file.blob);
  assert.equal(preview.added.drills,1);
  target.set(history,{text:'local answer',correct:true});
  await assert.rejects(applyStudy(preview,yes),/已变化/);
  assert.equal(target.read(key),null);
  assert.equal(target.read(history).text,'local answer');
  assert.equal((await previewStudy(file.blob)).added.drills,0);
});

const questions=[{id:'q1',options:['A','B','C','D']},{id:'q2',options:['A','B','C']},{id:'q3',options:['A','B']}];
const shared={library:[{...paper,questions},{id:'short',parentPaperId:paperId,questions},
  {id:'unrelated',questions}]};

test('专项草稿和整卷作答互斥，双向保护同题，保留同卷其他答案、笔记和异卷同题号',async()=>{
  for(const [localId,remoteId] of [['short',paperId],[paperId,'short']]){
    device().set(STUDY,{lessons:{
      [remoteId]:{answers:{q1:{selected:1},q3:{selected:0}},drafts:{q2:1},notes:{s1:'incoming'}},
      unrelated:{answers:{q1:{selected:1}}}
    }});
    const file=await exportStudy(shared),target=device();
    const existing={drafts:{q1:3},answers:{q2:{selected:0}},notes:{s1:'my sentence'}};
    target.set(STUDY,{lessons:{[localId]:existing}});
    const preview=await previewStudy(file.blob,shared);
    assert.equal(preview.heldAnswers,2);
    assert.equal(preview.added.lessons,2);
    await applyStudy(preview,yes);
    const data=target.read(STUDY).lessons;
    assert.deepEqual(data[localId],existing);
    assert.deepEqual(data[remoteId].answers,{q3:{selected:0}});
    assert.deepEqual(data[remoteId].drafts,{});
    assert.deepEqual(data[remoteId].notes,{s1:'incoming'});
    assert.deepEqual(data.unrelated.answers,{q1:{selected:1}});
  }
});

test('旧题组只有一道选择冲突时不产生空整卷，预览正确报告无须写入',async()=>{
  device().set(STUDY,{lessons:{[paperId]:{answers:{q1:{selected:1}}}}});
  const file=await exportStudy(shared),target=device();
  const local={lessons:{short:{drafts:{q1:3}}}};
  target.set(STUDY,local);
  const preview=await previewStudy(file.blob,shared);
  assert.equal(preview.canApply,false);
  assert.equal(preview.skipped.lessons,1);
  assert.equal(preview.heldAnswers,1);
  assert.deepEqual(target.read(STUDY),local);
});

test('按每题真实选项数隔离越界值，保留漏答、合法的末选项和同课笔记，原件不变',async()=>{
  const source=device(),original={lessons:{
    short:{
      answers:{q1:{selected:17},q2:{selected:2,firstWrong:9},q3:{selected:-1,firstWrong:-1}},
      drafts:{q1:3,q3:2},notes:{s1:'my note'}
    },
    [paperId]:{answers:{q1:{selected:0,firstWrong:1,review:{attempts:1,lastAt:99,anchor:99,stage:1,choice:11}}}},
    retired:{answers:{q1:{selected:5}}}
  }};
  source.set(STUDY,original);
  const {blob,counts,warnings}=await exportStudy(shared);
  assert.equal(counts.lessons,3);
  assert.match(warnings.join(' '),/4 项精听选择/);
  const result=JSON.parse(await blob.text()).data.lessons;
  assert.deepEqual(result.short.answers,{q2:{selected:2},q3:{selected:-1,firstWrong:-1}});
  assert.deepEqual(result.short.drafts,{q1:3});
  assert.deepEqual(result.short.notes,{s1:'my note'});
  assert.deepEqual(result[paperId].answers,{q1:{selected:0,firstWrong:1}});
  assert.deepEqual(result.retired,original.lessons.retired);
  assert.deepEqual(source.read(STUDY),original);
});

test('旧备份导入也核对实际选项，已无有效进度的课不恢复最近播放指针',async()=>{
  device().set(STUDY,{lastLesson:'short',lessons:{
    short:{answers:{q1:{selected:11}},drafts:{q2:3}},
    [paperId]:{answers:{q1:{selected:3}}}
  }});
  const unverified=await exportStudy(),target=device();
  const preview=await previewStudy(unverified.blob,shared);
  assert.match(preview.warnings.join(' '),/2 项精听选择/);
  assert.equal(preview.added.lessons,1);
  await applyStudy(preview,yes);
  assert.equal(target.read(STUDY).lastLesson,undefined);
  assert.deepEqual(target.read(STUDY).lessons,{[paperId]:{answers:{q1:{selected:3}}}});
});

test('旧活动指针只认同一场次的有效已交卷归档，其他场次和损坏归档仍禁止导入',async()=>{
  archive();
  const {blob}=await exportStudy(index),target=device();
  target.set(CURRENT_EXAM,active);
  for(const value of [result,{...result,id:active.id,choices:[0]}]){
    target.set(resultKey,value);
    await assert.rejects(previewStudy(blob,index),/模考进行中/);
  }
  target.set(resultKey,{...result,id:active.id});
  const preview=await previewStudy(blob,index);
  await applyStudy(preview,yes);
  assert.deepEqual(target.read(CURRENT_EXAM),active);
  assert.equal(target.read(resultKey).id,active.id);
  assert.equal(target.read(STUDY).words.first.term,'first');
});

test('交卷后归档中断只取已完成成绩，保留旧设备，恢复时只记一次且不编造订正',async()=>{
  const source=device();
  const saved={...result,pendingStudy:true,owner:'DO_NOT_TRANSFER',heardTo:18};
  source.set(CURRENT_EXAM,saved);
  const file=await exportStudy(index);
  assert.equal(file.needsReview,true);
  assert.equal(file.counts.results,1);
  assert.match(file.warnings.join(' '),/待归档/);
  const text=await file.blob.text();
  assert.doesNotMatch(text,/DO_NOT_TRANSFER|heardTo|pendingStudy/);
  assert.deepEqual(JSON.parse(text).data.results[paperId],result);
  assert.equal(source.length,1);
  assert.deepEqual(source.read(CURRENT_EXAM),saved);
  const target=device();
  await applyStudy(await previewStudy(file.blob,index),yes);
  assert.equal(target.length,1);
  assert.deepEqual(target.read(resultKey),result);
  assert.equal((await previewStudy(file.blob,index)).canApply,false);
});

test('不重复收录同场成绩，不用过期副本替换更新归档，不导出无法核对的成绩',async()=>{
  for(const updated of [result,{...result,id:'next',finishedAt:2000}]){
    const source=archive(updated);
    source.set(CURRENT_EXAM,{...result,pendingStudy:true});
    const file=await exportStudy(index);
    assert.equal(file.counts.results,1);
    assert.deepEqual(JSON.parse(await file.blob.text()).data.results[paperId],updated);
    assert.deepEqual(source.read(resultKey),updated);
  }
  for(const old of [active,{...result,choices:[0]}, {...result,paperId:'unknown'}]){
    device().set(CURRENT_EXAM,{...old,pendingStudy:true});
    const file=await exportStudy(index);
    assert.equal(file.counts.results,0);
    assert.equal(file.needsReview,old.status==='done');
  }
});
