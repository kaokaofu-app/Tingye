import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {materialStart,materialWindows} from '../public/exam-sections.mjs';
import * as desk from '../public/listening-index.mjs';
import {createCatalog} from '../service/library.mjs';
import {restorePromptCues} from '../service/prompt-cues.mjs';

function example(){
  const line=(id,start,end,en)=>({id,start,end,en});
  const q=(paperNumber,from,to,prompt,start,end,ref)=>({
    paperNumber,prompt,promptAudio:{start,end},evidence:[ref],material:{from,to,kind:'对话'}
  });
  return {
    audio:{duration:63},
    sentences:[
      line('a',0,2,'Section A.'),
      line('b',4,5,'Conversation one.'),
      line('c',6,9,'My concert begins tomorrow.'),
      line('d',10,12,'Question 1. When?'),
      line('e',21,22,'What begins'),
      line('f',22,23,'tomorrow?'),
      line('g',35,38,'Section B.'),
      line('h',38,40,'Conversation two.'),
      line('i',40,45,'We meet at the park.'),
      line('j',47,49,'Where?'),
      line('k',60,62,'End of test.')
    ],
    questions:[q(1,1,2,'When?',11,12,'c'),q(2,1,2,'What begins tomorrow?',21,23,'c'),q(3,3,3,'Where?',47,49,'i')]
  };
}
const first={from:1,to:2,start:4,end:23,first:1,last:5};
const second={from:3,to:3,start:38,end:49,first:7,last:9};

test('材料原声不带上一段停顿、下一节答题说明和整卷结束词，题干可跨两行',()=>{
  assert.equal(desk.materialWindows,materialWindows);
  assert.equal(desk.materialStart,materialStart);
  const lesson=example(),original=structuredClone(lesson);
  const rows=materialWindows(lesson);
  assert.deepEqual(rows,[first,second]);
  rows[0].start=999;
  assert.deepEqual(materialWindows(lesson),[first,second]);
  assert.deepEqual(lesson,original);
});

test('缺少或损坏题干、证据、原句或原声时跳过不确定的范围，不借用题外的时间',()=>{
  for(const input of [null,{}, {sentences:[]}, {questions:[{}],audio:{duration:2},sentences:[null]}]){
    assert.deepEqual(materialWindows(input),[]);
  }
  const change=(alter,expected)=>{
    const lesson=example();
    alter(lesson);
    assert.deepEqual(materialWindows(lesson),expected,alter.toString());
  };
  change(l=>{l.sentences[4].id='a';},[]);
  change(l=>{l.sentences[5].start=18;},[]);
  change(l=>{l.audio.duration=45;},[first]);
  change(l=>{l.questions[2].promptAudio.end=48.9;},[first]);
  change(l=>{l.questions[2].promptAudio.start=46;},[first]);
  change(l=>{l.questions[2].promptAudio.end=62;},[first]);
  change(l=>{l.questions[2].paperNumber=2;},[first]);
  change(l=>{l.questions[2].evidence=['c'];},[first]);
  change(l=>{l.questions[0].evidence=['missing'];},[second]);
  change(l=>{l.questions[0].material.to=1.5;},[second]);
  change(l=>{l.questions[1].material.from=2;},[second]);
  change(l=>{l.questions[0].promptAudio=null;},[second]);
  change(l=>{l.questions[1].promptAudio=null;},[]);
  change(l=>{delete l.questions[1];},[]);
  change(l=>{l.sentences[3].en='Question 1. When? Question.';},[second]);
  change(l=>{l.sentences[4].en='Section B. What begins';},[second]);
  change(l=>{l.sentences[2].kind='direction';},[second]);
});

test('听力目录按是否有原声筛选，保留考级、年份、月份、套号和题号',()=>{
  const lesson=(id,level,set)=>({...example(),id,title:'练习',level,exam:{year:2024,month:12,set}});
  const library=[lesson('four','CET-4',1),lesson('six','CET-6',2)];
  const find=search=>desk.listeningResults(library,{search}).map(row=>row.l.id);
  for(const text of ['六级听力','含听力 六级','六级有录音','大学英语六级真题原声 Q3'])assert.deepEqual(find(text),['six']);
  assert.deepEqual(find('2024年12月四级真题第一套听力'),['four']);
  for(const text of ['无听力','六级不含录音','六级没有原声','真题无听力 Q2'])assert.deepEqual(find(text),[]);
  assert.deepEqual(find('听力'),['four','six']);
});

// 开源版不分发本机真题。源文件可用时同时检查未修正的原始 JSON 和运行时目录。
const raw=(group,id)=>new URL('../private-content/'+group+'/'+id+'-full.json',import.meta.url);
const news=raw('five4','cet4-2021-12-2'),passage=raw('five6','cet6-2022-09-1');
const read=url=>JSON.parse(readFileSync(url,'utf8'));
const absoluteClock=l=>l.sentences.flatMap(s=>l.wordTimings[s.id].map(tick=>Math.round(s.start*100)+tick));
const text=l=>l.sentences.map(s=>s.en).join(' ');

test('两处独立报幕留在整卷，Q1、Q4 不多播下一段首词，更版时不强行修剪', {skip:!existsSync(news)},()=>{
  const original=read(news);
  assert.equal(original.questions[0].promptAudio.end,110.31);
  assert.equal(original.questions[3].promptAudio.end,249.7);
  const changed=structuredClone(original);
  changed.sentences.find(s=>s.id==='s023').en='Questioning.';
  changed.wordTimings.s044=[0,70];
  restorePromptCues(changed);
  assert.equal(changed.questions[0].promptAudio.end,110.31);
  assert.equal(changed.questions[3].promptAudio.end,249.7);
  for(const prefix of ['/private-content/','/content/']){
    const lesson=structuredClone(original);
    lesson.audio.src=lesson.audio.src.replace('/private-content/',prefix);
    restorePromptCues(lesson);
    assert.equal(lesson.questions[0].promptAudio.end,109.39);
    assert.equal(lesson.questions[3].promptAudio.end,248.98);
    assert.deepEqual(lesson.sentences,original.sentences);
    assert.deepEqual(lesson.wordTimings,original.wordTimings);
    const once=structuredClone(lesson);
    restorePromptCues(lesson);
    assert.deepEqual(lesson,once);
  }
});

test('拆出下一篇报幕时保留原文、旧 ID、每个词的绝对时间，重复处理不会再拆', {skip:!existsSync(passage)},()=>{
  const original=read(passage);
  for(const change of [
    l=>{l.audio.src='/changed.mp3';},
    l=>{l.wordTimings.s110[0]=2;},
    l=>{l.sentences.find(s=>s.id==='s111').en+=' Extra.';}
  ]){
    const lesson=structuredClone(original);
    change(lesson);
    restorePromptCues(lesson);
    assert.equal(lesson.sentences.length,original.sentences.length);
    assert.equal(lesson.sentences.find(s=>s.id==='s110').end,652.89);
  }
  for(const prefix of ['/private-content/','/content/']){
    const lesson=structuredClone(original);
    lesson.audio.src=lesson.audio.src.replace('/private-content/',prefix);
    restorePromptCues(lesson);
    assert.equal(lesson.questions[10].promptAudio.end,651.97);
    assert.deepEqual(lesson.sentences.find(s=>s.id==='s110-intro'),{id:'s110-intro',start:651.97,end:652.89,en:'passage'});
    assert.equal(text(lesson),text(original));
    assert.deepEqual(absoluteClock(lesson),absoluteClock(original));
    assert.deepEqual(lesson.sentences.filter(s=>s.id!=='s110-intro').map(s=>s.id),original.sentences.map(s=>s.id));
    const once=structuredClone(lesson);
    restorePromptCues(lesson);
    assert.deepEqual(lesson,once);
  }
});

// 单独核对每一条被裁掉的原文。不能只检查原文依据，否则漏掉整段中没有直接出题的句子也会通过。
const announcements=[
  /^(?:college english test|section [abc]\b|directions\b|part 2\b|listening comprehension\b|20\s?2\d|试音结束)/i,
  /^(?:in this (?:part|section)|at the end of each|you will hear|both the|all the listening|two passages in section|after you hear)/i,
  /^(?:(?:the )?recordings will be played|the passage and the questions|from the four choices|mark A, B, C and D)/i,
  /^(?:C\.|news\.|passage)$/i,
  /^(?:then,? mark the corresponding letter|on answer sheet|with a single line through)\b/i,
  /^(?:that's the end of listening|听力考试结束|the hearing test is finished|wait for the question of the next part|now from the test)/i
];
const root=fileURLToPath(new URL('../',import.meta.url));
test('本机 43 份整卷逐句核对题干、答案依据、遗漏原文、播放上界和下一篇开头',
  {skip:!existsSync(news)||!existsSync(passage)},async t=>{
    const lib=await createCatalog(root,true)(true);
    const full=lib.lessons.filter(l=>l.exam);
    const study=new Map(lib.study.map(row=>[row.id,row]));
    assert.ok(lib.study.filter(row=>!row.exam).every(row=>row.windows==null));
    assert.ok([...lib.timing,...lib.grading].every(row=>!Object.hasOwn(row,'windows')));
    const durations=[],counts=[0,0,0,0,0],kinds={};
    let included=0,excluded=0,total=0;
    for(const l of full){
      const {sentences,questions}=l;
      const windows=materialWindows(l);
      assert.deepEqual(study.get(l.id).windows,windows,l.id);
      const covered=new Set();
      let previous;
      assert.equal(windows.length,questions.filter((q,i)=>q.material.from===i+1).length,l.id);
      for(const row of windows){
        const {from,to,start,end,first,last}=row;
        const label=l.id+' Q'+from+'–'+to;
        assert.equal(from,(previous?.to??0)+1,label);
        assert.ok(start>=(previous?.end??0)&&start<end&&end<=l.audio.duration,label);
        assert.ok(Number.isInteger(first)&&Number.isInteger(last)&&first>(previous?.last??-1)&&first<=last,label);
        assert.equal(sentences[first].start,start,label);
        assert.equal(sentences[last].end,end,label);
        assert.equal(end,questions[to-1].promptAudio.end,label);
        for(let i=first;i<=last;i++){
          const s=sentences[i];
          assert.ok(s.start>=start&&s.end<=end,label+' '+s.id);
          assert.notEqual(s.kind,'direction',label+' '+s.id);
          assert.doesNotMatch(s.en,/^(?:section [abc]\b|directions\b|that's the end of listening)/i,label+' '+s.id);
          covered.add(s.id);
        }
        for(let n=from;n<=to;n++){
          const q=questions[n-1],cue=q.promptAudio;
          assert.equal(q.material.from,from,label);
          assert.equal(q.material.to,to,label);
          assert.equal(materialStart(l,n-1),first,label);
          assert.ok(start<=cue.start&&cue.start<cue.end&&cue.end<=end,label);
          assert.ok(q.evidence.length&&q.evidence.every(id=>covered.has(id)&&sentences.findIndex(s=>s.id===id)>=first),label);
          assert.ok(sentences.some(s=>s.start<=cue.start&&s.end>cue.start),label);
          assert.ok(sentences.some(s=>s.end===cue.end),label);
          total++;
        }
        const seconds=+(end-start).toFixed(3);
        durations.push(seconds);
        counts[Math.ceil(seconds/60)-1]++;
        const kind=questions[from-1].material.kind;
        kinds[kind]=(kinds[kind]??0)+1;
        previous=row;
      }
      assert.equal(previous.to,questions.length,l.id);
      included+=covered.size;
      for(const s of sentences){
        if(covered.has(s.id))continue;
        excluded++;
        assert.ok(s.kind==='direction'||announcements.some(re=>re.test(s.en.trim())),l.id+' '+s.id);
      }
      if(l.id==='cet6-2022-09-1-full'){
        assert.equal(windows.find(w=>w.to===11).end,651.97);
        assert.equal(windows.find(w=>w.from===12).start,666.25);
      }
      if(l.id==='cet4-2021-12-2-full'){
        assert.equal(windows.find(w=>w.to===4).end,248.98);
        assert.equal(windows.find(w=>w.from===5).start,264.59);
      }
    }
    const search=query=>desk.listeningResults(lib.study,{search:query}).map(row=>row.l.id);
    assert.equal(search('六级听力').length,lib.study.filter(l=>l.level==='CET-6').length);
    assert.deepEqual(search('2024年12月四级真题第一套听力'),['cet4-2024-12-1-full']);
    assert.deepEqual(search('无听力'),[]);
    assert.ok(full.length>=43&&durations.length>=323&&total>=1075);
    assert.equal(total,full.reduce((n,l)=>n+l.questions.length,0));
    t.diagnostic(JSON.stringify({papers:full.length,questions:total,windows:durations.length,kinds,
      included,excluded,minimum:Math.min(...durations),maximum:Math.max(...durations),byMinute:counts}));
  });
