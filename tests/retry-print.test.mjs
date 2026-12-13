import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {arrangeLesson,arrangePaper} from '../service/question-layout.mjs';
import {retrySelection,retryEdition,loadRetrySheets} from '../public/retry-sheet.mjs';
import {retryPaperHTML} from '../public/retry-print.js';
import {escapeHtml} from '../public/html.js';

const source=new URL('../private-papers/',import.meta.url);
const json=name=>JSON.parse(readFileSync(new URL(name,source),'utf8'));
const corpus={skip:!existsSync(new URL('catalog.json',source))};
const wrong=(paper,n)=>({paper,n,part:n<=25?'listening':'reading',first:'X',title:'历史笔记'});
const selected=(id,ns)=>retrySelection(ns.map(n=>wrong(id,n))).papers[0];
function recording(id){
  const item=json(id.includes('2020')?'../private-content/cet/2020-12-full.json':
    '../private-content/five'+id[3]+'/'+id+'-full.json');
  arrangeLesson(item);
  return item;
}

test('按原卷归并错题，保留共享录音的不同套号，乱序整卷与精听重复题只出现一次',()=>{
  const id='cet6-2025-12-1',other='cet6-2025-12-3';
  const rows=[wrong(id,46),wrong(other,1),{part:'listening',l:{id:id+'-full'},q:{id:'q1'},n:1},
    wrong(id,1),wrong(id,1),wrong(id,27),{part:'listening',l:{id:'ubc-study-abroad'},n:1},
    {part:'reading',n:1,paper:id},wrong('',5),wrong(id,56),wrong(id,'46'),wrong('not-a-paper',25)];
  const result=retrySelection(rows);
  assert.equal(result.skipped,6);
  assert.equal(result.merged,2);
  assert.equal(result.count,4);
  assert.deepEqual(result.papers.map(p=>[p.id,p.rows.map(r=>r.n)]),[[id,[1,27,46]],[other,[1]]]);
  assert.doesNotMatch(JSON.stringify(result),/历史笔记|first|prompt/);
});

test('逐套检查全部题号、听力材料提示和闭卷保密，答案页逐题附原句',corpus,()=>{
  let questions=0;
  for(const {id} of [...json('catalog.json'),{id:'cet4-2020-12-1'}]){
    const demo=id.includes('2020'),paper=demo?null:arrangePaper(json(id+'.json'));
    const material=demo?id:paper.listening?.materialPaper;
    const lesson=material&&recording(material);
    const ns=Array.from({length:demo?25:55},(_,i)=>i+1).filter(n=>n>25||lesson);
    const edition=retryEdition(selected(id,ns),paper,lesson);
    assert.ok(edition,id);
    const grouped=edition.groups.flatMap(g=>g.questions);
    assert.deepEqual(grouped.map(q=>q.n),ns,id);
    const plain=retryPaperHTML([edition]),combined=retryPaperHTML([edition],true);
    const prior=combined.split('<section class="rp-answers"')[0];
    assert.equal(prior+'</article>',plain,id);
    assert.doesNotMatch(plain,/rp-answer|rp-spoken|data-rp-answer|答案与原句/);
    assert.equal(plain.match(/data-rp-item=/g).length,ns.length,id);
    assert.equal(combined.match(/data-rp-answer=/g).length,ns.length,id);
    assert.ok(grouped.every(q=>q.refs.length&&q.refs.every(line=>line.text.trim())),id);
    for(const q of grouped){
      assert.equal(q.key,q.n<26?'ABCD'[lesson.questions[q.n-1].answer]:paper.reading.keys[q.n],id);
      if(q.n<26){
        assert.equal(q.type,'listen');
        assert.ok(!plain.includes(escapeHtml(q.prompt)),id+' 听力题干 '+q.n);
        assert.ok(combined.includes(escapeHtml(q.prompt)),id);
        assert.ok(combined.includes(escapeHtml(q.refs[0].text)),id);
        assert.ok(plain.indexOf('材料 '+lesson.questions[q.n-1].material.number+' ')<plain.indexOf('data-rp-item="'+q.n+'"'),id);
      }
    }
    if(!demo){
      assert.equal(edition.groups.filter(g=>g.type==='passage').length,2);
      assert.equal(plain.match(/class="rp-bank"/g).length,1);
      assert.equal(plain.match(/class="rp-blank"/g).length,10);
      assert.equal(plain.match(/class="rp-item rp-match"/g).length,10);
      assert.match(edition.href,new RegExp('paper='+id+'#q'+ns[0]+'$'));
    }
    questions+=ns.length;
  }
  assert.equal(questions,3635);
});

test('示范短篇按原题号定位整段材料，不暴露听力题目或误用另一个题号',corpus,()=>{
  const id='cet4-2020-12-1',lesson=recording(id);
  const row={part:'listening',n:3,l:{id:id+'-n2',parentPaperId:id+'-full'},q:{id:lesson.questions[2].id}};
  const {papers:[selection]}=retrySelection([row]);
  const item=retryEdition(selection,null,lesson);
  assert.equal(item.groups[0].info.from,3);
  assert.equal(item.href,'');
  const html=retryPaperHTML([item]);
  assert.equal(html.includes(escapeHtml(lesson.questions[2].prompt)),false);
  assert.equal(html.includes(escapeHtml(item.groups[0].questions[0].refs[0].text)),false);
  selection.rows[0].lessonQuestion='wrong-origin';
  assert.equal(retryEdition(selection,null,lesson),null);
});

test('单卷内材料错位、空证据、不完整题库停止组卷，题面转义且仅请求本站指定原卷',corpus,async()=>{
  const id='cet4-2025-12-2',paper=arrangePaper(json(id+'.json')),lesson=recording(id);
  const pick=selected(id,[3,26,36,46]);
  assert.equal(retryEdition(pick,{...paper,id:'cet4-2025-12-1'},lesson),null);
  assert.equal(retryEdition(pick,paper,{...lesson,id:'cet4-2025-12-1-full'}),null);
  assert.equal(retryEdition(pick,paper,{...lesson,audio:{src:'https://example.org/other.mp3'}}),null);
  const swapped=structuredClone(lesson);
  swapped.questions[2].evidence=['missing'];
  assert.equal(retryEdition(pick,paper,swapped),null);
  const reading=selected(id,[26,46]);
  const item=retryEdition(reading,paper);
  item.groups[1].questions[0].prompt='<script>demo</script>';
  const html=retryPaperHTML([item],true);
  assert.match(html,/&lt;script&gt;demo/);
  assert.doesNotMatch(html,/<script>/);
  const calls=[];
  const loaded=await loadRetrySheets([reading,pick],{fetcher:async(url,opts)=>{
    assert.equal(opts.mode,'same-origin');
    calls.push(url);
    return {ok:url.startsWith('/api/papers/'),json:async()=>paper};
  }});
  assert.equal(loaded.sheets.length,1);
  assert.equal(loaded.missing[0],pick);
  assert.deepEqual(calls,['/api/papers/'+id,'/api/papers/'+id,'/api/library/'+id+'-full']);
});

test('同一原声只取一次，材料仍按各自原卷排列，取消后不继续加载',corpus,async()=>{
  const ids=['cet6-2025-12-1','cet6-2025-12-3'];
  const choices=ids.map(id=>selected(id,[2,25]));
  const audio=recording(ids[0]),calls=[];
  const result=await loadRetrySheets(choices,{fetcher:async url=>{
    calls.push(url);
    return {ok:true,json:async()=>url.startsWith('/api/papers/')?arrangePaper(json(url.split('/').at(-1)+'.json')):audio};
  }});
  assert.equal(calls.filter(c=>c.startsWith('/api/library/')).length,1);
  assert.deepEqual(result.sheets.map(s=>s.id),ids);
  assert.equal(result.missing.length,0);
  const controller=new AbortController();
  controller.abort();
  const cancelled=await loadRetrySheets(choices,{signal:controller.signal,fetcher:async()=>assert.fail('已取消')});
  assert.equal(cancelled,null);
});

