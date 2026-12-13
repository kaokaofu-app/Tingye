// 只在回环和独立空目录测试。人工构造的小文件用来精确比对字节，用户的原卷和密钥不参与。
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, mkdir, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {request} from 'node:http';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {brotliDecompressSync,gunzipSync} from 'node:zlib';
import {createListeningServer} from '../server.mjs';

const sha=data=>createHash('sha256').update(data).digest('hex');
const site='https://demo.example', id='cet4-2021-12-1', privateId='cet4-2021-12-2';
const voice='0123456789',text='听页'.repeat(800),audioPath='/content/listen/part.mp3',fileName='a'.repeat(64)+'.pdf';
const getJSON=r=>JSON.parse(r.body.toString('utf8'));
const noCache=r=>assert.match(r.headers['cache-control'],/no-store/);

async function local(t,{published=true,manifest=true,origin=published?site:'',previous}={}) {
  const root=await mkdtemp(join(tmpdir(),'ty-servetest-'));
  const files={};
  async function put(name,value,add=published){
    const data=Buffer.from(typeof value==='string'?value:JSON.stringify(value));
    const f=join(root,name);
    await mkdir(dirname(f),{recursive:true});
    await writeFile(f,data);
    if(add)files[name]=[data.length,sha(data)];
  }
  t.after(()=>rm(root,{recursive:true,force:true}));
  await put('public/index.html',text);
  await put('public/site.css',text);
  await put('public/ty-word-ABCD1234.js',text);
  await put('public/vendor/pdfjs/LICENSE','text');
  await put('public/stale.js','other',false);
  await put('public/content/listen/part.mp3',voice);
  await put('private-content/listen/part.mp3',voice,false);
  const lesson=(pub,overrides={})=>({
    id:pub?id+'-full':'lesson-private',title:'听力测样',
    source:{public:pub,name:'课程',rights:'仅限测试',url:'https://demo.example/'},
    audio:{src:pub?audioPath:'/private-content/listen/part.mp3',duration:8},
    sentences:[{id:1,start:0,end:4,en:'One question is enough.'}],
    questions:[{id:'q1',answer:1,prompt:'Is it?',options:['NO','YES'],explanation:'yes',evidence:['1']}],
    ...overrides
  });
  await put('public/content/listen/lesson.json',lesson(true,{exam:{minutes:25}}));
  await put('public/content/listen/incomplete.json',lesson(true,{id:'empty',questions:[]}));
  await put('private-content/listen/lesson.json',lesson(false),false);
  await put('published-papers/catalog.json',[{id,hasListening:true},{id,hasListening:true},{id:'not-a-paper'}]);
  await put('published-papers/'+id+'.json',{id,listening:{keys:{1:'B'}},pdf:'/paper-files/'+fileName});
  await put('published-papers/'+privateId+'.json',{id:privateId});
  await put('published-papers/assets/'+fileName,voice);
  await put('published-papers/assets/'+'b'.repeat(64)+'.pdf',voice);
  await put('private-papers/catalog.json',[{id:privateId}],false);
  await put('private-papers/'+privateId+'.json',{id:privateId},false);
  const scope={format:'tingye-release-v1',edition:'cet',studyRoom:false,studyOrigin:'',openLessons:true};
  if(previous){
    await put('public/app.js','current');
    const old={};
    for(const [name,source] of Object.entries(previous.files)){
      await put('service/previous-ui/public/'+name,source,false);
      old['public/'+name]=[Buffer.byteLength(source),previous.badDigest?'c'.repeat(64):sha(source)];
    }
    await put('service/previous-ui/index.json',{...scope,...previous.scope,files:old},false);
  }
  if(manifest)await put('service/release-index.json',{...scope,files},false);
  let called=0;
  const server=createListeningServer({root,publicMode:published,publicOrigin:origin,
    fetchImpl:async()=>{called++;throw Error('test sent an unexpected request');}});
  await new Promise((resolve,reject)=>server.once('error',reject).listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    server.closeAllConnections();
    await new Promise(done=>server.close(done));
    assert.equal(called,0);
  });
  const port=server.address().port;
  const send=(path,headers={},method='GET',payload)=>new Promise((resolve,reject)=>{
    const req=request({host:'127.0.0.1',port,method,path,headers,timeout:7500},res=>{
      const chunks=[];
      res.on('data',b=>chunks.push(b));
      res.on('error',reject);
      res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));
    });
    req.on('error',reject).on('timeout',()=>req.destroy(Error('request timeout')));
    req.end(payload);
  });
  return {send,put,origin:'http://127.0.0.1:'+port};
}

test('新旧发布模式下均以卷面和目录为准，只能取公开题面、匹配的音频与原卷',async t=>{
  for(const manifest of [false,true]){
    const {send}=await local(t,{manifest});
    const r=await send('/api/context');
    noCache(r);
    assert.equal(getJSON(r).access,'public');
    assert.equal(getJSON(r).canPair,false);
    assert.equal((await send('/api/pair/info')).status,403);
    assert.deepEqual(getJSON(await send('/api/papers')),[{id,hasListening:true}]);
    assert.equal(getJSON(await send('/api/papers/'+id)).id,id);
    assert.equal(getJSON(await send('/api/papers/'+id+'/evidence/1')).evidence[0].id,1);
    assert.equal((await send('/api/papers/'+id+'/evidence/2')).status,404);
    for(const p of ['/api/papers/'+privateId,'/private-content/listen/part.mp3','/api/library/empty',
        '/api/library/lesson-private','/paper-files/'+'b'.repeat(64)+'.pdf','/content/listen/incomplete.json',
        '/study-room','/service/release-index.json']){
      const missing=await send(p);
      assert.equal(missing.status,404,p);noCache(missing);
    }
    assert.equal((await send('/vendor/pdfjs/LICENSE')).status,200);
    if(manifest)assert.equal((await send('/stale.js')).status,404);
    const wrong=await send('/api/library',{},'POST');
    assert.equal(wrong.status,405);assert.equal(wrong.headers.allow,'GET, HEAD');
  }
});

test('本机记录不进入公开缓存，非本机来源不能使用本机配对、题库或 AI 讲题',async t=>{
  const {send,origin}=await local(t,{published:false});
  assert.equal(getJSON(await send('/api/context')).canPair,true);
  assert.equal(getJSON(await send('/api/papers'))[0].id,privateId);
  const r=await send('/api/library?view=summary',{origin});
  assert.equal(getJSON(r).length,2);
  assert.equal(r.headers.etag,undefined);noCache(r);
  noCache(await send('/private-content/listen/part.mp3'));
  for(const headers of [{origin:'https://other.example'},{origin:origin.replace('http:','https:')},{'x-real-ip':'127.0.0.1'},{'sec-fetch-site':'cross-site'}]){
    assert.equal(getJSON(await send('/api/context',headers)).canPair,false);
    assert.equal(getJSON(await send('/api/library?view=study',headers)).length,1);
    assert.equal((await send('/api/explain',headers,'POST','{}')).status,403);
    assert.equal((await send('/api/pair/info',headers)).status,403);
  }
});

test('目录只为有历史答题的设备读取公共评分索引，正文、释义、原声路径均不混入',async t=>{
  const {send}=await local(t);
  const r=await send('/api/library?view=grading'),rows=getJSON(r);
  assert.deepEqual(rows,[{id:id+'-full',questions:[{id:'q1',answer:1,optionCount:2}]}]);
  assert.equal(getJSON(await send('/api/library?view=summary'))[0].sentences,undefined);
  const row=getJSON(await send('/api/library?view=study'))[0];
  assert.equal(row.questions[0].explanation,undefined);
  assert.equal(getJSON(await send('/api/library/'+id+'-full')).questions[0].explanation,'yes');
  assert.equal((await send('/api/library?view=grading',{'if-none-match':r.headers.etag})).status,304);
});

test('正文协商 Brotli、gzip、原文、406，跨编码弱校验与多次并发 GET 结果一致',async t=>{
  const {send}=await local(t);
  const items=await Promise.all(Array.from({length:32},(_,i)=>
    send('/',{'accept-encoding':i%2?'br, gzip':'gzip;q=1, br;q=.2'})));
  const {etag}=items[0].headers;
  for(const [i,r] of items.entries()){
    assert.equal(r.status,200);assert.equal(r.headers.etag,etag);
    assert.equal(r.headers.vary,'Accept-Encoding');
    assert.equal(r.headers['content-encoding'],i%2?'br':'gzip');
    assert.equal(Number(r.headers['content-length']),r.body.length);
    assert.equal((i%2?brotliDecompressSync:gunzipSync)(r.body).toString(),text);
  }
  assert.equal((await send('/',{'accept-encoding':'*;q=0, identity;q=1'})).body.toString(),text);
  assert.equal((await send('/',{'accept-encoding':'br;q=0, gzip;q=0, identity;q=0'})).status,406);
  const cached=await send('/',{'if-none-match':'"old", '+etag.slice(2)});
  assert.equal(cached.status,304);assert.equal(cached.body.length,0);
  assert.equal(cached.headers.etag,etag);assert.equal(cached.headers.vary,'Accept-Encoding');
  assert.equal((await send('/',{'if-none-match':'*'})).status,304);
  const head=await send('/',{'accept-encoding':'br'},'HEAD');
  assert.equal(head.status,200);assert.equal(head.body.length,0);
  assert.equal(Number(head.headers['content-length']),items[1].body.length);
});

test('版本指纹与内容一致才可长期缓存，未打版本、旧查询参数和根页面必须重新验证',async t=>{
  const {send,put}=await local(t);
  const version=sha(text).slice(0,16);
  for(const url of ['/site.css?v='+version,'/ty-word-ABCD1234.js']){
    const response=await send(url);
    assert.equal(response.status,200);assert.match(response.headers['cache-control'],/immutable/);
    assert.equal((await send(url,{'if-none-match':response.headers.etag})).status,304);
  }
  for(const url of ['/?v='+version,'/site.css','/site.css?v=old','/site.css?v=','/site.css?v='+version+'&origin=old']){
    assert.equal((await send(url)).headers['cache-control'],'no-cache');
  }
  await put('public/site.css','incorrect-size');
  noCache(await send('/site.css'));
  assert.equal((await send('/site.css')).status,503);
});

test('同尺寸热更新后丢弃旧脚本和旧校验值，公开 API 中不返回磁盘位置',async t=>{
  const {send,put}=await local(t,{published:false});
  const old=await send('/site.css');
  await new Promise(resolve=>setTimeout(resolve,12));
  await put('public/site.css','题页'.repeat(800));
  const next=await send('/site.css',{'if-none-match':old.headers.etag});
  assert.equal(next.status,200);
  assert.notEqual(next.headers.etag,old.headers.etag);
  assert.equal(next.body.toString(),'题页'.repeat(800));
  for(const address of ['/not-here.js','/bad%','//missing','/site.css/no-file.js']){
    const result=await send(address);
    assert.ok([404,400].includes(result.status));
    assert.deepEqual(Object.keys(getJSON(result)),['error']);
    assert.doesNotMatch(result.body.toString(),/ty-servetest|Error|\.mjs/);
  }
});

test('原声和 PDF 的 HEAD、单段、末尾、越界及版本变化，避免跨版本拼接',async t=>{
  const {send}=await local(t);
  for(const path of [audioPath,'/paper-files/'+fileName]){
    const head=await send(path,{range:'bytes=2-3'},'HEAD');
    assert.equal(head.status,200);
    assert.equal(head.body.length,0);
    assert.equal(head.headers['content-length'],'10');
    assert.equal(head.headers['accept-ranges'],'bytes');
    assert.equal(head.headers.etag,'"'+sha(voice)+'"');
    for(const [range,expect,bytes] of [['0-0','0','0-0'],['3-','3456789','3-9'],['-2','89','8-9'],
            ['5-400','56789','5-9'],['-200','0123456789','0-9']]){
      const r=await send(path,{range:'bytes='+range,'if-range':head.headers.etag});
      assert.equal(r.status,206);
      assert.equal(r.body.toString(),expect);
      assert.equal(r.headers['content-range'],'bytes '+bytes+'/10');
      assert.equal(Number(r.headers['content-length']),r.body.length);
    }
    for(const range of ['-0','-','4-0','10-','0-1,4-6','x','9-99999999999999999999']){
      const r=await send(path,{range:'bytes='+range});
      assert.equal(r.status,416);assert.equal(r.headers['content-range'],'bytes */10');noCache(r);
    }
    for(const header of [{'if-range':'"old"'},{'if-range':'W/'+head.headers.etag},{range:'items=1-2'}]){
      const r=await send(path,{range:'bytes=0-0',...header});
      assert.equal(r.status,200);
      assert.equal(r.headers['content-range'],undefined);
      assert.equal(r.body.toString(),voice);
    }
    const cached=await send(path,{'if-none-match':'W/'+head.headers.etag});
    assert.equal(cached.status,304);
    assert.equal(cached.body.length,0);
  }
});

test('听写按原句核对，私有题目、错误来源、畸形正文和超长输入都不能提交',async t=>{
  const {send}=await local(t);
  const path='/api/study/dictation';
  const post=(body,headers={})=>send(path,{'content-type':'application/json',origin:site,...headers},'POST',typeof body==='string'?body:JSON.stringify(body));
  const body={lessonId:id+'-full',sentenceId:'1',typed:'One question is enough'};
  const match=await post(body);noCache(match);assert.equal(getJSON(match).correct,true);
  const missed=getJSON(await post({...body,typed:'One is enough'}));
  assert.equal(missed.correct,false);
  assert.equal(missed.changes.length,1);
  for(const [payload,headers,status] of [[body,{origin:'https://other.example'},403],
      [body,{'content-type':'text/plain'},415],['not JSON',{},400],['null',{},400],
      [{...body,typed:'  '},{},400],[{...body,typed:'a'.repeat(4001)},{},400],
      [{...body,lessonId:'lesson-private'},{},404],[{...body,typed:'a'.repeat(26000)},{},413]]){
    const result=await post(payload,headers);assert.equal(result.status,status);noCache(result);
  }
  const closed=await local(t,{origin:''});
  assert.equal((await closed.send(path,{origin:'','content-type':'application/json'},'POST',JSON.stringify(body))).status,403);
});

test('恢复限时考试只需要计时和每题选项数，不连带下载正确选项与题干',async t=>{
  const {send}=await local(t);
  const timing=await send('/api/library?view=timing');
  assert.equal(timing.status,200);
  assert.deepEqual(getJSON(timing),[{id:id+'-full',exam:{minutes:25},audio:{duration:8},questions:[{optionCount:2}]}]);
  assert.equal((await send('/api/library?view=timing',{'if-none-match':timing.headers.etag})).status,304);
});

test('仅对相同题库范围的上一版指纹提供静态兼容，不把新版字节塞给旧脚本',async t=>{
  const files={'app.js':'first','ty-exam-CX8RNVYK.js':'shared','listening-drills.css':'old css'};
  const {send,put}=await local(t,{previous:{files}});
  const old='/app.js?v='+sha('first').slice(0,16);
  for(const [url,body] of [[old,'first'],['/ty-exam-CX8RNVYK.js','shared'],
    ['/listening-drills.css?v='+sha('old css').slice(0,16),'old css'],
    ['/app.js?v='+sha('current').slice(0,16),'current']]){
    const response=await send(url);
    assert.equal(response.status,200,url);
    assert.equal(response.body.toString(),body);
    assert.match(response.headers['cache-control'],/immutable/);
    assert.equal((await send(url,{'if-none-match':response.headers.etag})).status,304);
  }
  assert.equal((await send('/app.js')).body.toString(),'current');
  for(const url of [old+'&other=1','/app.js?v=0123456789abcdef','/ty-exam-095RI9KP.js']){
    const response=await send(url);
    assert.equal(response.status,410,url);noCache(response);
  }
  await put('service/previous-ui/public/app.js','incorrect',false);
  assert.equal((await send(old)).status,410);
});

test('材料授权、研习室来源、摘要或文件白名单不符时不启用上一代资源',async t=>{
  const files={'app.js':'first'};
  for (const change of [{scope:{edition:'open'}},{scope:{openLessons:false}},{scope:{studyOrigin:site}},
    {scope:{studyRoom:true}},{badDigest:true},{files:{...files,'index.html':'wrong'}},
    {files:{...files,'content/sub/lesson.json':'wrong'}}]){
    const {send}=await local(t,{previous:{files,...change}});
    assert.equal((await send('/app.js?v='+sha('first').slice(0,16))).status,410);
    assert.equal((await send('/app.js')).body.toString(),'current');
    assert.equal((await send('/')).body.toString(),text);
  }
});
