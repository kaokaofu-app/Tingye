// 对部署入口做只读核验，不提交答卷，也不触发 AI 请求。
// node deploy/verify.mjs http://127.0.0.1:18778 [--all-evidence] [--open-only | --exclude-noncommercial]
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {parseArgs} from 'node:util';

const {values,positionals}=parseArgs({allowPositionals:true,options:{
  'all-evidence':{type:'boolean'},'open-only':{type:'boolean'},'exclude-noncommercial':{type:'boolean'},
  'study-origin':{type:'string'},'legacy':{type:'boolean'}
}});
const base = new URL(positionals[0] || 'http://127.0.0.1:18778/');
const full=values['all-evidence'],open=values['open-only'],nc=values['exclude-noncommercial'],legacy=values.legacy;
assert.ok(positionals.length<=1&&['http:','https:'].includes(base.protocol)&&!base.username&&!base.password);
assert.ok(!(open&&nc),'仅开放题组版不能排除其全部题组');
assert.ok(!full||['127.0.0.1','[::1]','localhost'].includes(base.hostname),'逐题回归限定本机候选版，避免给公开站点增加请求');
assert.ok(!legacy||!full,'旧版只核验基础功能');
const room=values['study-origin']||'https://study.kaokaofu.top';
let requests=0;
async function request(path,options={},expected=[200,206]){
  const url=new URL(path,base);
  assert.equal(url.origin,base.origin,'不得跟随题目里的外部来源');
  for(let attempt=1;;attempt++){
    let response;
    requests++;
    try {
      response=await fetch(url,{signal:AbortSignal.timeout(45000),redirect:'error',...options});
    } catch(error) {
      if(attempt>=3)throw new Error(path+' 请求未完成',{cause:error});
      continue;
    }
    if(expected.includes(response.status))return response;
    await response.body?.cancel();
    if(response.status<500||attempt>=3)throw new Error(path+' HTTP '+response.status);
  }
}
// 公网逐项核验时限制同时请求数，避免慢文件阻塞其余试卷。
async function checkAll(items,check){
  const queue=items[Symbol.iterator]();
  await Promise.all(Array.from({length:4},async()=>{for(const item of queue)await check(item);}));
}
const get=async path=>(await request(path)).json();
async function cachedJSON(path){
  const res=await request(path);
  const data=await res.json();
  if(!legacy){
    const etag=res.headers.get('etag');
    assert.ok(etag,path);
    assert.match(res.headers.get('cache-control')||'',/no-cache/,path);
    await request(path,{headers:{'If-None-Match':etag}},[304]);
  }
  return data;
}

async function bytes(path){
  const res=await request(path,{headers:{Range:'bytes=0-31'}},[206]);
  const data=Buffer.from(await res.arrayBuffer());
  assert.equal(data.length,32,path);
  assert.match(res.headers.get('content-range')||'',/^bytes 0-31\/[1-9][0-9]+$/,path);
  if(path.endsWith('.pdf'))assert.equal(data.toString('ascii',0,5),'%PDF-',path);
  if(legacy)return;
  const etag=res.headers.get('etag');
  assert.match(etag||'',/^"[a-f0-9]{64}"$/,path);
  if(full){
    const head=await request(path,{method:'HEAD'},[200]);
    const size=Number(head.headers.get('content-length'));
    assert.ok(size>32&&head.headers.get('etag')===etag&&head.headers.get('accept-ranges')==='bytes',path);
    const end=await request(path,{headers:{Range:'bytes=-8','If-Range':etag}},[206]);
    assert.equal(end.headers.get('content-range'),'bytes '+(size-8)+'-'+(size-1)+'/'+size,path);
    assert.equal((await end.arrayBuffer()).byteLength,8);
  }
}

async function assets(){
  const sources=new Set();
  const pages=await Promise.all(['/','/practice/index.html','/legal.html'].map(async path=>{
    const res=await request(path);
    const html=await res.text();
    const csp=res.headers.get('content-security-policy')||'';
    assert.match(csp,/frame-ancestors 'none'/);
    assert.ok(!res.headers.get('cache-control')?.includes('immutable'));
    assert.ok(!html.includes('/art/listening.webp'),path);
    for(const attr of html.matchAll(/\b(?:src|href)="([^"]+)"/g)){
      const url=new URL(attr[1],new URL(path,base));
      if(url.origin===base.origin&&url.pathname.match(/\.(?:js|mjs|css|woff|svg|txt)$|\/LICENSE$/))
        sources.add(url.pathname+url.search);
    }
    return {html,csp};
  }));
  const [home,practice,legal]=pages;
  const enabled=!home.html.includes('data-study-room="pending"');
  assert.equal(enabled,!practice.html.includes('data-study-room="pending"'));
  assert.ok(!values['study-origin']||enabled,'期望启用研习室');
  assert.ok(home.html.includes('data-public-edition="'+(open?'open':'cet')+'"'));
  assert.ok(legal.html.includes('ECDICT'));
  assert.equal(legal.html.includes(room+'/legal/'),enabled);
  if(enabled)assert.ok(home.csp.includes("frame-src 'self' "+room+";"),'研习室域名和 CSP 必须一致');
  assert.equal(/CC BY-NC-SA/i.test(legal.html),!nc);
  await checkAll(sources,async path=>{
    const res=await request(path);
    const data=Buffer.from(await res.arrayBuffer());
    assert.ok(data.length>0,path);
    const hash=path.match(/\?v=([0-9a-f]{16})$/)?.[1];
    if(hash)assert.equal(createHash('sha256').update(data).digest('hex').slice(0,16),hash,path);
    if(hash||/^\/ty-.*-(?:[A-Z0-9]{8}|[a-f0-9]{16})\.js$/.test(path))assert.match(res.headers.get('cache-control')||'',/immutable/,path);
    if(path.includes('embedded-room.js')&&enabled)assert.ok(data.includes(room),path);
  });
  console.log(sources.size+' 项静态依赖与入口缓存已核验');
}

const contextResponse=await request('/api/context');
const context=await contextResponse.json();
assert.equal(context.access,'public');
assert.equal(context.canPair,false);
assert.match(contextResponse.headers.get('cache-control')||'',/no-store/);
if(!legacy)await assets();
const lessons=await cachedJSON('/api/library?view=summary');
assert.equal(lessons.length,open?3:nc?46:49);
const media=new Set(lessons.map(lesson=>lesson.audio.src));
await checkAll(media,async src=>{assert.match(src,/^\/content\//);await bytes(src);});
const papers=await cachedJSON('/api/papers');
assert.equal(papers.length,open?0:72);
const files=new Set(),byId=new Map(),evidence=[];
let outlines,graded=0;
if(!legacy){
  const [study,grading,timing]=await Promise.all(['study','grading','timing'].map(key=>cachedJSON('/api/library?view='+key)));
  assert.deepEqual(study.map(r=>r.id),lessons.map(r=>r.id),'精听目录');
  assert.deepEqual(grading,study.map(({id,parentPaperId,questions})=>({
    id,...(parentPaperId===undefined?{}:{parentPaperId}),
    questions:questions.map(q=>({id:q.id,answer:q.answer,optionCount:q.options.length}))
  })),'旧档核对索引');
  assert.deepEqual(timing,study.filter(l=>l.exam).map(({id,exam,audio,questions})=>({
    id,exam:{minutes:exam.minutes},audio:{duration:audio.duration},
    questions:questions.map(q=>({optionCount:q.options.length}))
  })),'模考校验索引不得泄露答案和题干');
  for(const row of study)byId.set(row.id,row);
  outlines=await cachedJSON('/api/papers/review');
  assert.deepEqual(Object.keys(outlines).sort(),papers.map(r=>r.id).sort());
}
await checkAll(papers,async ({id,hasListening,material})=>{
  assert.match(id,/^cet[46]-\d{4}-\d{2}-[123]$/);
  const path='/api/papers/'+id;
  const paper=await get(path);
  assert.equal(paper.id,id);
  for(const ref of JSON.stringify(paper).matchAll(/\/paper-files\/[a-f0-9]{40,64}\.(?:pdf|md|mp3)/g))files.add(ref[0]);
  if(legacy)return;
  // 以完整试卷为准，逐项核对首屏轻量数据和错题本索引，不能因提速改变题序或答案。
  const {recording,...print}=await get(path+'?view=practice');
  assert.deepEqual(print,paper,id);
  assert.equal(Boolean(recording),hasListening,id);
  const keys={...paper.listening?.keys,...paper.reading.keys};
  const numbers=Object.keys(keys).map(Number).sort((a,b)=>a-b);
  assert.equal(numbers.length,hasListening?55:30,id);
  assert.equal(outlines[id].answers,numbers.map(n=>keys[n]).join(''),id);
  for(let n=26;n<=55;n++)assert.ok(outlines[id].prompts[n]?.trim(),id+' Q'+n);
  graded+=numbers.length;
  if(!hasListening)return;
  const lesson=byId.get(material+'-full');
  assert.ok(lesson&&recording.id===lesson.id&&lesson.audio.src===recording.audio.src,id);
  assert.equal(recording.questions.length,25,id);
  assert.equal(recording.wordTimings,undefined);
  assert.equal(recording.audio.peaks,undefined);
  const printed=paper.listening.blocks.flatMap(b=>b.questions);
  const citations=new Map(recording.sentences.map(s=>[s.id,s.en]));
  const referenced=new Set();
  recording.questions.forEach((q,i)=>{
    const n=i+1,original=lesson.questions[i];
    assert.equal(q.paperNumber??n,n,id);
    assert.equal(q.id,original.id,id);
    assert.equal(q.prompt,printed[i].stem,id);
    assert.equal('ABCD'[q.answer],keys[n],id);
    assert.deepEqual(q.options,original.options,id);
    assert.deepEqual(q.material,printed[i].material,id);
    assert.equal(q.explanation,undefined);
    assert.ok(q.evidence.length>0,id);
    for(const sid of q.evidence){
      assert.ok(citations.get(sid)?.trim(),id+' Q'+n);
      referenced.add(sid);
    }
    evidence.push({path:path+'/evidence/'+n,id,n,index:i,lessonId:lesson.id,audio:lesson.audio.src,
      lines:q.evidence.map(sid=>[sid,citations.get(sid)])});
  });
  assert.equal(citations.size,referenced.size,id);
});
await checkAll(files,async url=>{
  if(url.endsWith('.md')){
    assert.ok((await (await request(url)).text()).trim().length>0,url);
    return;
  }
  await bytes(url);
});
if(!open){
  const sample=await get('/api/papers/cet4-2021-12-1/evidence/1');
  assert.ok(sample.evidence.length&&media.has(sample.audio));
  const demo=await get('/api/library/cet4-2020-12-1-full');
  assert.equal(demo.questions.length,25);
  assert.equal(files.size,134);
  if(!legacy){assert.equal(evidence.length,1450);assert.equal(graded,3610);}
}
if(full)await checkAll(evidence,async item=>{
  const verified=await get(item.path);
  assert.equal(verified.paperId,item.id);
  assert.equal(verified.lessonId,item.lessonId);
  assert.equal(verified.questionIndex,item.index);
  assert.equal(verified.number,item.n);
  assert.equal(verified.audio,item.audio);
  assert.deepEqual(verified.evidence.map(s=>[s.id,s.en]),item.lines,item.path);
  assert.ok(verified.evidence.every(s=>s.start>=0&&s.end>s.start),item.path);
});
console.log(JSON.stringify({papers:papers.length,lessons:lessons.length,audio:media.size,files:files.size,
  choices:graded,paired:evidence.length,allEndpointsChecked:Boolean(full),requests}));
