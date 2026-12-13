import test, {afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {applyStudy, exportStudy, previewStudy} from '../public/study-transfer.js';
import {CURRENT_EXAM, LAST_PAPER, STUDY, emptyData, validData} from '../public/study-schema.mjs';
import {paperAttempt} from '../public/paper-attempt.js';
import {DefaultScheduler} from '../public/vendor/fsrs-6.0.1.mjs';

// 测试使用每例独立的内存储存区，绝不读取浏览器配置文件或开发者自己的学习记录。
class MemoryStorage {
  map = new Map();
  get length() { return this.map.size; }
  key(i) { return [...this.map.keys()][i] ?? null; }
  getItem(key) { return this.map.get(key) ?? null; }
  setItem(key, value) { this.beforeSet?.(key); this.map.set(key,String(value)); }
  removeItem(key) { this.map.delete(key); }
  put(key, obj) { this.setItem(key,JSON.stringify(obj)); }
  read(key) { return JSON.parse(this.getItem(key)); }
}
const originalStorage = Object.getOwnPropertyDescriptor(globalThis,'localStorage');
const originalNavigator = Object.getOwnPropertyDescriptor(globalThis,'navigator');
function useStorage(storage = new MemoryStorage()) {
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage});
  return storage;
}
function useLocks(request) {
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request}}});
}
afterEach(() => {
  for (const [name,desc] of [['localStorage',originalStorage],['navigator',originalNavigator]]) {
    if (desc) Object.defineProperty(globalThis,name,desc);
    else delete globalThis[name];
  }
});

const id = 'cet4-2025-12-1';
const lesson = id + '-full';
const prefix = 'tingye.paper.' + id + '.';
const correction = 'tingye.correction.' + id + '.reading.26';
const result = 'tingye.exam.result.v1.' + lesson;
const marker = 'tingye.intensive.v1.ab.' + lesson;
const paper = {
  id, year:2025, month:12, level:4, set:1, listening:{keys:{1:'A'}},
  reading:{keys:{26:'C',27:'A',36:'N',46:'D'}}
};
const now = 1797052600000;
const confirm = {confirmed:true};
function source() {
  const store = useStorage();
  const review = {attempts:2, lastAt:now, choice:1, stage:1, anchor:now};
  store.put(STUDY, {
    lastLesson:lesson, prefs:{volume:0.8,apiKey:'EXCLUDE_PREF'}, token:'EXCLUDE_TOKEN',
    lessons:{[lesson]:{index:2, position:105.5, answers:{q1:{selected:1, attempts:3, firstWrong:-1, at:now, review}},
      notes:{s1:'上下文\n<&>'}, drafts:{q2:3}}, untouched:{answers:{},index:0}},
    words:{tree:{term:'Tree',meaning:'树',lessonId:lesson,lessonTitle:'精听',lineId:'s1',at:now}}
  });
  store.put(CURRENT_EXAM,{status:'active',owner:'EXCLUDE_ACTIVE',id:'EXCLUDE_ACTIVE_ID'});
  store.put(result,{status:'done',paperId:lesson,owner:'EXCLUDE_OWNER',heardTo:201,flags:[true,false],choices:[null,1],
    finishedAt:now,reason:'time',id:'result-1'});
  store.put(marker,[{start:20.25,end:24.5}]);
  store.put('tingye.drills.dictation.'+lesson+'.s1',{values:[],text:'Hello'});
  store.put('tingye.drills.choice.'+lesson+'.s2.all',{values:[1,null,2],text:''});
  store.put('tingye.drills.cloze.'+lesson+'.s3.custom30',{values:['reader',null,'one'],text:''});
  store.put('tingye.dictation.'+lesson+'.s1',{correct:true,text:'Hello'});
  store.put('tingye.drills.prefs',{fold:true,private:'EXCLUDE_DICTIONARY'});
  store.setItem(LAST_PAPER,id+'/writing');
  store.put(prefix+'exam.session',{flagged:[1,26],elapsed:61});
  store.setItem(prefix+'exam.position','q26');
  store.setItem(prefix+'exam.updated-ms',String(now));
  store.setItem(prefix+'exam.flag.1','1');
  store.setItem(prefix+'exam.elapsed-ms','65000');
  store.setItem(prefix+'exam.audio-ms','5800');
  store.setItem(prefix+'listening.1','D');
  store.setItem(prefix+'reading.36','N');
  store.put(prefix+'reading.word-bank',{26:'M',27:'C'});
  store.setItem(prefix+'writing.draft','Never lose this.');
  store.put(correction,{paper:id,title:'四级',part:'reading',n:26,first:'A',done:true,review:{...review,choice:'C'}});
  store.setItem('tingye.ai.key','EXCLUDE_APIKEY');
  store.setItem('tingye.studyroom.chat','EXCLUDE_CHAT');
  store.setItem('tingye.theme','EXCLUDE_THEME');
  store.setItem(prefix+'unknown','EXCLUDE_OTHER');
  return store;
}
async function file() { source(); return (await exportStudy()).blob; }
async function portableFile() {
  const blob = await file();
  const local = useStorage();
  const preview = await previewStudy(blob);
  return {blob,local,preview};
}

test('一份备份覆盖七类学习记录，排除未知键、偏好、密钥、模考会话及聊天',async () => {
  source();
  const {blob,filename,counts,createdAt,warnings} = await exportStudy();
  assert.match(filename,/\.json$/);
  assert.equal(new Date(createdAt).toISOString(),createdAt);
  assert.deepEqual(counts,{lessons:1,words:1,papers:1,corrections:1,results:1,drills:4,markers:1,skills:0});
  assert.deepEqual(warnings,[]);
  const raw = await blob.text();
  assert.doesNotMatch(raw,/EXCLUDE|owner/);
  assert.equal(validData(JSON.parse(raw).data),true);
});

test('预览零写入，必须确认，禁止克隆预览、重复应用及导入重复数据',async () => {
  const {local,preview,blob} = await portableFile();
  assert.equal(local.length,0);
  assert.equal(preview.canApply,true);
  await assert.rejects(applyStudy(preview),/确认/);
  await assert.rejects(applyStudy({...preview},confirm),/失效/);
  await assert.rejects(applyStudy(preview,{confirmed:'true'}),/确认/);
  assert.equal(local.length,0);
  assert.deepEqual((await applyStudy(preview,confirm)).added,preview.counts);
  assert.equal(local.getItem(CURRENT_EXAM),null);
  assert.equal(local.read(result).status,'done');
  assert.deepEqual(local.read(result).choices,[null,1]);
  assert.equal(local.getItem(LAST_PAPER),id+'/writing');
  assert.equal(local.read(STUDY).lastLesson,lesson);
  assert.equal(local.read(STUDY).lessons[lesson].answers.q1.review.stage,1);
  assert.equal(local.read(correction).review.choice,'C');
  assert.deepEqual(local.read(marker),[{start:20.25,end:24.5}]);
  assert.equal(local.read('tingye.dictation.'+lesson+'.s1').text,'Hello');
  const current = paperAttempt(paper);
  assert.deepEqual(current.read().answers,{1:'D',26:'M',27:'C',36:'N'});
  assert.equal(current.read().drafts.writing,'Never lose this.');
  assert.deepEqual(current.readFlags(),[1,26]);
  assert.equal(current.readPosition(),'q26');
  assert.equal(current.readAudio(),5800);
  assert.equal(current.readElapsedMs(),65000);
  await assert.rejects(applyStudy(preview,confirm),/失效/);
  const again = await previewStudy(blob);
  assert.equal(again.canApply,false);
  assert.deepEqual(again.counts,again.skipped);
  await assert.rejects(applyStudy(again,confirm),/没有/);
});

test('真实试卷模块生成的交卷快照、重新作答与历史可再次读取',async () => {
  useStorage();
  const first = paperAttempt(paper);
  assert.ok(first.pick(1,'B'));
  assert.ok(first.pick(26,'C'));
  assert.ok(first.draft('translation','Translation.'));
  assert.ok(first.finish(10800));
  const graded = paperAttempt(paper);
  const firstBackup = await exportStudy();
  assert.deepEqual(firstBackup.warnings,[]);
  assert.ok(graded.redo());
  const next = paperAttempt(paper);
  assert.ok(next.pick(27,'O'));
  assert.ok(next.draft('writing','Second.'));
  const nextBackup = await exportStudy();
  assert.deepEqual(nextBackup.warnings,[]);
  useStorage();
  await applyStudy(await previewStudy(firstBackup.blob),confirm);
  assert.deepEqual(paperAttempt(paper).result,graded.result);
  useStorage();
  await applyStudy(await previewStudy(nextBackup.blob),confirm);
  const restored = paperAttempt(paper);
  assert.equal(restored.round,1);
  assert.deepEqual(restored.history,next.history);
  assert.deepEqual(restored.read(),next.read());
  assert.equal(restored.read().drafts.writing,'Second.');
});

test('词汇调度经导出恢复后能继续复习，新建词不要求原文来源',async () => {
  const scheduler = await DefaultScheduler();
  let card = scheduler.newCard();
  for (const grade of [1,3,4,1,3,2]) {
    card = scheduler.review({card,grade,now:card.dueAt}).card;
    useStorage().put(STUDY,{words:{tree:{term:'tree',meaning:'树',at:now,lessonId:'',lineId:'',lessonTitle:'',review:card}}});
    const {blob,warnings} = await exportStudy();
    assert.deepEqual(warnings,[]);
    const storage = useStorage();
    await applyStudy(await previewStudy(blob),confirm);
    const imported = storage.read(STUDY).words.tree.review;
    assert.deepEqual(imported,JSON.parse(JSON.stringify(card)));
    const active = {...imported,dueAt:new Date(imported.dueAt),lastReviewAt:new Date(imported.lastReviewAt)};
    const later = scheduler.review({card:active,grade:3,now:card.dueAt}).card;
    assert.equal(later.reps,card.reps + 1);
  }
});

test('同课只补缺漏，保留本机题目作答、笔记、生词、音量、整卷草稿与订正',async () => {
  const blob = await file(), local = useStorage();
  const prefs = {volume:0,muted:true};
  local.put(STUDY,{prefs,lastLesson:'other',lessons:{[lesson]:{drafts:{q1:2},notes:{s1:'本机'},position:303}},
    words:{tree:{term:'tree',meaning:'本机释义'}}});
  local.setItem(prefix+'writing.draft','My local answer.');
  const preview = await previewStudy(blob);
  assert.equal(preview.skipped.papers,1);
  assert.equal(preview.skipped.corrections,1);
  assert.equal(preview.skipped.words,1);
  await applyStudy(preview,confirm);
  const state = local.read(STUDY), saved = state.lessons[lesson];
  assert.equal(state.lastLesson,'other');
  assert.equal(state.words.tree.meaning,'本机释义');
  assert.deepEqual(state.prefs,prefs);
  assert.equal(saved.position,303);
  assert.equal(saved.notes.s1,'本机');
  assert.equal(saved.answers?.q1,undefined);
  assert.deepEqual(saved.drafts,{q1:2,q2:3});
  assert.equal(local.getItem(prefix+'writing.draft'),'My local answer.');
  assert.equal(local.getItem(prefix+'listening.1'),null);
  assert.equal(local.getItem(correction),null);
});

test('初始化的空题组不应阻止恢复播放位置或最近一课',async () => {
  const blob = await file(), local = useStorage();
  local.put(STUDY,{lastLesson:'default',lessons:{[lesson]:{index:0,position:0,notes:{},answers:{},drafts:{}}}});
  await applyStudy(await previewStudy(blob),confirm);
  assert.equal(local.read(STUDY).lastLesson,lesson);
  assert.equal(local.read(STUDY).lessons[lesson].position,105.5);
});

test('导入前和确认时都检查进行中的模考',async () => {
  const blob = await file(), local = useStorage();
  local.put(CURRENT_EXAM,{status:'active'});
  await assert.rejects(previewStudy(blob),/模考/);
  local.put(CURRENT_EXAM,{status:'done'});
  const preview = await previewStudy(blob);
  local.put(CURRENT_EXAM,{status:'active'});
  await assert.rejects(applyStudy(preview,confirm),/模考/);
  assert.equal(local.length,1);
});

test('本机存储损坏时保留可导出的其他项，不用备份覆盖损坏的数据',async () => {
  const blob = await file(), local = source();
  local.setItem(STUDY,'{');
  local.setItem(correction,'null');
  const {warnings,counts} = await exportStudy();
  assert.equal(counts.papers,1);
  assert.equal(counts.words,0);
  assert.equal(counts.corrections,0);
  assert.match(warnings.join(' '),/2 项/);
  local.removeItem(CURRENT_EXAM);
  await assert.rejects(previewStudy(blob),/格式异常/);
  assert.equal(local.getItem(STUDY),'{');
});

test('被拒绝的存储、锁冲突、其他标签页的新作答都不能无提示覆盖',async () => {
  const {local,preview,blob} = await portableFile();
  local.setItem(prefix+'reading.42','A');
  await assert.rejects(applyStudy(preview,confirm),/变化/);
  assert.equal(local.length,1);
  local.removeItem(prefix+'reading.42');
  useLocks(async (name,opts,cb) => {
    assert.equal(opts.ifAvailable,true);
    return cb(name === prefix+'attempt' ? null : {name});
  });
  await assert.rejects(applyStudy(await previewStudy(blob),confirm),/其他标签页/);
  assert.equal(local.length,0);
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get(){throw Error('internal');}});
  await assert.rejects(exportStudy(),/存储权限/);
  await assert.rejects(previewStudy(blob),/存储权限/);
});

test('存储配额不足时从第一项到最后一项依次注入失败，全部回滚',async () => {
  const {local,preview,blob} = await portableFile();
  await applyStudy(preview,confirm);
  const writes = local.length;
  assert.ok(writes > 10);
  for (let failAt = 1; failAt <= writes; failAt++) {
    const store = useStorage();
    store.put(STUDY,{prefs:{volume:0}});
    const before = new Map(store.map);
    const plan = await previewStudy(blob);
    let calls = 0;
    store.beforeSet = () => {
      if (++calls === failAt) throw new DOMException('full','QuotaExceededError');
    };
    await assert.rejects(applyStudy(plan,confirm),/空间不足/);
    assert.deepEqual(store.map,before);
  }
});

test('提交中途另一个标签页写入时，回滚不得删除新值',async () => {
  const {local,preview} = await portableFile();
  let first;
  local.beforeSet = key => {
    if (!first) first = key;
    else local.map.set(first,'changed elsewhere');
  };
  await assert.rejects(applyStudy(preview,confirm),/未能全部撤销/);
  assert.deepEqual(local.map,new Map([[first,'changed elsewhere']]));
});

test('拒绝非备份、损坏、版本错误、超量或非 UTF-8 文件，始终不写数据',async () => {
  const {blob,local} = await portableFile();
  const json = JSON.parse(await blob.text());
  for (const invalid of [
    new Blob([]), new Blob(['{}']), new Blob([Uint8Array.of(255,255)]),
    new Blob([JSON.stringify({...json,version:2})]), new Blob([JSON.stringify({...json,checksum:'wrong'})]),
    new Blob([JSON.stringify({...json,other:true})]), new Blob(['{"format":']),
    {size:16*1024*1024+1,arrayBuffer(){throw Error('不该读取超限文件');}}
  ]) await assert.rejects(previewStudy(invalid),/备份|选择|版本/);
  assert.equal(local.length,0);
});

test('旧版成绩允许缺省计时，历史摘要须包含两项时间，题量与作答数应相符',async () => {
  const data = emptyData();
  const result = {answers:{reading:{26:'C'},listening:{}},drafts:{writing:'',translation:''},right:1,wrong:0,blank:4};
  const history = {round:0,right:1,wrong:0,blank:4,elapsedMs:0,submittedAt:0};
  data.papers[id] = {attempt:{round:1,result,history:[history]}};
  assert.equal(validData(data),true);
  for(const name of ['elapsedMs','submittedAt']){
    delete history[name];
    assert.equal(validData(data),false);
    history[name]=0;
  }
  result.right=2;
  assert.equal(validData(data),false);
  result.answers.listening[1]='B';
  assert.equal(validData(data),true);
  result.answers={reading:{},listening:{}};
  assert.equal(validData(data),false);
  Object.assign(result,{right:0,wrong:0,blank:5});
  assert.equal(validData(data),true);
});

test('整卷重做漏答允许保留已有订正次数，但空选项不能计作已订正',async () => {
  const {data} = JSON.parse(await (await file()).text());
  const row = data.corrections[id+'.reading.26'];
  row.done = false;
  Object.assign(row.review,{choice:'',stage:0,anchor:0});
  assert.equal(validData(data),true);
  row.review.stage = 1;
  assert.equal(validData(data),false);
  Object.assign(row.review,{stage:0,anchor:Date.now()});
  assert.equal(validData(data),false);
});

test('即使文件校验码正确，非法学习字段、位置、成绩、数组、原型字段也会被结构校验阻断',async () => {
  const {data:template} = JSON.parse(await (await file()).text());
  const bad = [
    d => d.words.tree.review = {reps:-1},
    d => d.lessons[lesson].answers.q1.selected = -2,
    d => d.lessons[lesson].answers.q1.review.stage = 6,
    d => d.lessons[lesson].answers.q1.review.lastAt = 0,
    d => d.lessons[lesson].answers.q1.review.anchor += 1,
    d => d.corrections[id+'.reading.26'].done = false,
    d => d.corrections[id+'.reading.26'].review.anchor = 0,
    d => Object.assign(d.corrections[id+'.reading.26'].review,{stage:0,choice:'A'}),
    d => d.lessons[lesson].position = Infinity,
    d => d.lessons[lesson].notes.s1 = 'x'.repeat(4001),
    d => d.words = JSON.parse('{"__proto__":{"polluted":true}}'),
    d => d.words.constructor = {term:'constructor',meaning:'x'},
    d => d.papers[id]['exam.flag.56'] = '1',
    d => d.papers[id]['exam.position'] = 'q0',
    d => d.papers[id]['r2.reading.41'] = 'A',
    d => d.papers[id]['reading.word-bank'] = {26:'M',27:'M'},
    d => d.papers[id].attempt = {round:0,result:{answers:{},drafts:{},right:999,blank:0,wrong:0}},
    d => d.papers[id].apiKey = 'private',
    d => d.results[lesson].status = 'active',
    d => d.results[lesson].choices[1] = {},
    d => d.corrections[id+'.reading.26'].n = 35,
    d => d.markers[lesson][0].end = -100,
    d => d.drills['cloze.'+lesson+'.s1.evil'] = {text:'',values:[]},
    d => d.lastPaper = 'javascript:void(0)',
    d => d.lastLesson = '__proto__',
    d => d.extra = true
  ];
  for (const change of bad) {
    const data = structuredClone(template);
    change(data);
    assert.equal(validData(data),false,String(change));
  }
  assert.equal(validData(emptyData()),true);
  assert.equal(({}).polluted,undefined);
});

test('额外练习与原声收藏单独迁移，旧备份可用，已有作文不会被覆盖',async()=>{
  const old=emptyData();delete old.skills;
  assert.equal(validData(old),true);
  const local=useStorage();
  const key='tingye.skill.v1.cet4-2021-12-1.writing';
  const draft={draft:'Test',answers:{},right:0,updatedAt:123,submittedAt:120,round:0,revision:'New version'};
  local.setItem(key,JSON.stringify(draft));
  local.setItem(STUDY,JSON.stringify({lessons:{story:{pins:{s01:100}}}}));
  const {blob,counts}=await exportStudy();
  assert.equal(counts.skills,1);
  const target=useStorage();
  const initial=await previewStudy(blob);
  await applyStudy(initial,confirm);
  assert.deepEqual(JSON.parse(target.getItem(key)),draft);
  assert.deepEqual(JSON.parse(target.getItem(STUDY)).lessons.story.pins,{s01:100});
  target.setItem(key,JSON.stringify({...draft,revision:'Newer version'}));
  assert.equal((await previewStudy(blob)).skipped.skills,1);
  assert.equal(JSON.parse(target.getItem(key)).revision,'Newer version');
});
