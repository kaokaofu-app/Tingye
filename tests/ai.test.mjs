// 测试只向内存中的替身发送请求。即使有环境变量，也不使用真实 API 密钥或模型。
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createTutor,readRequest} from '../service/tutor.mjs';
import {createExplanations,withPrevious} from '../public/explanation-memory.mjs';
import {Readable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';

const cred={provider:'openai',key:'unit-test-credential'};
const item={lessonId:'audio1',questionId:1,selected:1,followup:'请分析我的选项'};
const body={...cred,...item};
const lessons=[{
  id:'audio1',sentences:[{id:3,en:'She returned on Thursday.',start:72.21},{id:4,en:'withheld'}],
  questions:[{id:1,prompt:'When did she return?',options:['Thursday','Friday'],answer:0,
    evidence:[3],explanation:'Thursday',promptAudio:{note:'校对备注'}}]
}];
const response=(text='讲解',finish_reason='stop',total_tokens=23)=>Response.json({
  choices:[{message:{content:text,reasoning_content:'withheld'},finish_reason}],usage:{total_tokens}});
const status=code=>error=>error.status===code && !error.message.includes(cred.key);
test('服务端重建最小可信范围，未授权的正文、草稿、附加字段和凭证不会混进提示词',async()=>{
  let calls=0;
  const tutor=createTutor(async(url,config)=>{
    ++calls;
    assert.equal(new URL(url).host,'api.openai.com');
    assert.equal(config.redirect,'error');
    assert.equal(config.headers.Authorization,'Bearer '+cred.key);
    assert.ok(!config.body.includes('withheld')&&!config.body.includes(cred.key));
    const payload=JSON.parse(config.body);
    assert.equal(payload.store,false);
    assert.equal(payload.max_completion_tokens,1800);
    assert.equal(payload.stream,false);
    const context=JSON.parse(payload.messages[1].content);
    assert.equal(context.correct,'A');
    assert.equal(context.selected,'B');
    assert.equal(context.evidence.length,1);
    assert.equal(context.evidence[0].at,'1:12');
    assert.equal(context.recordingNote,'校对备注');
    assert.ok(!Object.hasOwn(context,'previous'));
    return response('证据是 Thursday。','length',42);
  });
  let meta;
  assert.equal(await tutor({...body,messages:[{content:'withheld'}],answer:1,draft:'withheld'},lessons,new AbortController().signal,
    null,null,value=>{meta=value;}),'证据是 Thursday。');
  assert.deepEqual(meta,{totalTokens:42,truncated:true});
  assert.equal(calls,1);
});
test('写作只发送题干及明确附加的草稿，兼容现有服务商参数及经确认的一轮追问',async()=>{
  let sent;
  const ask=createTutor(async(url,config)=>{
    sent=JSON.parse(config.body);
    assert.equal(new URL(url).host,'api.deepseek.com');
    assert.equal(sent.max_tokens,1800);
    assert.ok(!('store' in sent));
    return response();
  });
  const paper={id:'test',writing:{prompt:'Discuss reading.'},translation:{prompt:'withheld'}};
  const args={...cred,paperId:paper.id,part:'writing',provider:'deepseek'};
  const signal=new AbortController().signal;
  await ask(args,null,signal,null,paper);
  assert.ok(!Object.hasOwn(JSON.parse(sent.messages[1].content),'studentDraft'));
  const previous={question:'主旨？',answer:'阅读',extra:'withheld'};
  await ask({...args,draft:' My draft ',followup:'举例',previous},null,signal,null,paper);
  const user=JSON.parse(sent.messages[1].content);
  assert.equal(user.studentDraft,'My draft');
  assert.deepEqual(user.previous,{question:'主旨？',answer:'阅读'});
  assert.ok(!JSON.stringify(sent).includes('withheld'));
  await assert.rejects(ask({...args,draft:'x'.repeat(3001)},null,signal,null,paper),status(400));
});
test('拒绝无法核对的题目、无效选项、异常追问和不支持的模型参数，不扣手机额度',async()=>{
  let calls=0;
  const ask=createTutor(()=>{calls++;return response();});
  const run=(changes,collection=lessons)=>ask({...body,...changes},collection,new AbortController().signal,()=>calls++);
  for(const changes of [{key:''},{model:'\n'},{provider:'invalid'},{lessonId:[]},{selected:-2},{selected:2},
    {followup:'x'.repeat(601)},{followup:cred.key},{previous:{answer:''}},{previous:{question:'a',answer:'x'.repeat(1201)}}]) {
    await assert.rejects(run(changes),status(400));
  }
  await assert.rejects(run({questionId:'missing'}),status(404));
  await assert.rejects(run({},[{...lessons[0],sentences:[]}]),status(422));
  assert.equal(calls,0);
});
test('并发相同请求只放行一次，撤销和断线释放名额，无自动重发',async()=>{
  let used=0,calls=0;
  const c=new AbortController();
  const ask=createTutor(async(url,{signal})=>{calls++;await delay(500,null,{signal});return response();});
  const run=async data=>ask(data,lessons,c.signal,()=>used++);
  const first=run(body), other=run({...body,followup:'另一个问题'});
  await assert.rejects(run(body),status(409));
  await assert.rejects(run({...body,followup:'第三个'}),status(429));
  const another=run({...body,key:'another-test-key'});
  assert.equal(used,3);
  const all=Promise.all([first,other,another].map(p=>assert.rejects(p,status(499))));
  c.abort();await all;
  await assert.rejects(run(body),status(499));
  assert.equal(calls,3);
  assert.equal(used,3);
  const tiny=createTutor(async(_url,{signal})=>{await delay(500,null,{signal});},10);
  await assert.rejects(tiny(body,lessons,new AbortController().signal),status(504));
  await assert.rejects(tiny(body,lessons,new AbortController().signal),status(504));
});
test('不返还上游错误、推理文本和凭证，控制响应体大小及异常状态',async()=>{
  const run=fn=>createTutor(fn)(body,lessons,new AbortController().signal);
  for(const code of [401,402,403,408,429,502]){
    await assert.rejects(run(()=>new Response('secret '+cred.key,{status:code})),status(code===408?504:code));
  }
  await assert.rejects(run(()=>new Response('x'.repeat(262145))),status(502));
  await assert.rejects(run(()=>new Response('{}',{headers:{'content-length':'262145'}})),status(502));
  await assert.rejects(run(()=>new Response('<html>oops</html>')),status(502));
  await assert.rejects(run(()=>response('', 'content_filter')),status(422));
  await assert.rejects(run(()=>response('')),status(502));
  assert.equal(await run(()=>response('Secret '+cred.key)),'Secret [密钥已隐藏]');
});
test('长度与 MIME 限制覆盖分块上传和非法 JSON，允许中文字数上限内的草稿',async()=>{
  function data(parts,type='application/json; charset=utf-8'){
    const request=Readable.from(parts.map(p=>Buffer.from(p)));
    request.headers={'content-type':type};return request;
  }
  assert.deepEqual(await readRequest(data(['{"draft":','"写作"}'])),{draft:'写作'});
  await assert.rejects(readRequest(data(['{}'],'text/plain')),status(415));
  await assert.rejects(readRequest(data(['[]'])),status(400));
  await assert.rejects(readRequest(data(['{"x":"','x'.repeat(24*1024),'"}'])),status(413));
});
test('仅本次会话按作答、追问、原文、草稿和是否随附上轮命中，清除后不可取',()=>{
  const memory=createExplanations(2);
  const entry=memory.save(item,{text:'第一轮'});
  assert.equal(memory.find(item),entry);
  const different={...item,followup:'第二轮'};
  assert.equal(memory.find(different),undefined);
  assert.equal(memory.last(different),entry);
  const continued=withPrevious(different,entry);
  assert.deepEqual(continued.previous,{question:item.followup,answer:'第一轮'});
  assert.equal(memory.find(continued),undefined);
  memory.save(continued,{text:'第二轮答'});
  for(const change of [{selected:0},{excerpts:[2]},{draft:'new'}]){
    assert.equal(memory.last({...item,...change}),undefined);
  }
  memory.save(different,{text:'无历史'});
  assert.equal(memory.find(item),undefined);
  assert.equal(memory.find(continued).text,'第二轮答');
  const cut=withPrevious(item,{answer:'',question:'',text:'文'.repeat(1199)+'🌙'}).previous.answer;
  assert.equal(cut.length,1199);
  memory.clear();
  assert.equal(memory.last(different),undefined);
});
