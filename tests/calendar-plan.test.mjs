import test from 'node:test';
import assert from 'node:assert/strict';
import {createReviewCalendar} from '../public/calendar-plan.mjs';
import {upcomingWork} from '../public/learning-metrics.mjs';

const site='https://listen.example.org';
const now=+new Date(2028,1,28,12,0,0);
const day=(n,hour=9)=>new Date(2028,1,28+n,hour);
const empty=()=>upcomingWork([],{},now);
const word=at=>({term:'do not export',meaning:'私人词义',review:{dueAt:at.toISOString()}});
const calendar=async days=>(await createReviewCalendar(days,site,now).blob.text()).split('\r\n');

test('以真实复习计划为准，过期、已完成和第八天的内容都不进入文件',async()=>{
  const rows=[1,2,3,4,5].map(stage=>({done:true,part:'listening',review:{anchor:now,lastAt:now,stage}}));
  const days=upcomingWork(rows,{past:word(day(0)),today:word(day(0,13)),tomorrow:word(day(1)),
    last:word(day(6,23)),after:word(day(7,0))},now);
  const plan=createReviewCalendar(days,site,now);
  assert.equal(plan.count,5);
  assert.equal(plan.filename,'听页复习计划-20280228.ics');
  assert.equal(plan.blob.type,'text/calendar;charset=utf-8');
  const lines=await calendar(days);
  assert.deepEqual(lines.filter(x=>x.startsWith('DTSTART')),['20280228','20280229','20280302','20280304','20280305']
    .map(d=>'DTSTART;VALUE=DATE:'+d));
  assert(lines.includes('DTEND;VALUE=DATE:20280301'));
  assert(lines.includes('DTEND;VALUE=DATE:20280306'));
  assert(lines.includes('SUMMARY:听页复习 · 1 题 · 1 词'));
  assert(lines.includes('SUMMARY:听页复习 · 1 词'));
  assert.equal(lines.at(-1),'');
  assert.equal(createReviewCalendar(empty(),site,now),null);
});

test('同页重复导出沿用每一天的匿名 UUID，不添加提醒、订阅、个人资料或题目内容',async()=>{
  const days=empty();
  for(const d of days)Object.assign(d,{words:5,exercises:2,note:'private text',title:'私人题目'});
  const first=await calendar(days),second=await calendar(days);
  const ids=first.filter(s=>s.startsWith('UID:'));
  assert.equal(new Set(ids).size,7);
  assert.deepEqual(ids,second.filter(s=>s.startsWith('UID:')));
  assert(ids.every(s=>/^UID:[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(s)));
  for(const line of ['CLASS:PRIVATE','TRANSP:TRANSPARENT','URL:'+site+'/#progress']){
    assert.equal(first.filter(s=>s===line).length,7);
  }
  assert(!first.some(s=>/PRIVATE TEXT|私人题目|VALARM|ATTENDEE|ORGANIZER|METHOD:|RRULE:|[a-z]@/i.test(s)));
});

test('链接只使用来源，不带路径、查询或锚点，长行按 UTF-8 字节折叠',async()=>{
  const days=empty();
  days[0].words=Number.MAX_SAFE_INTEGER;
  days[0].exercises=Number.MAX_SAFE_INTEGER;
  const host='https://'+'e'.repeat(60)+'.'+'n'.repeat(48)+'.example.org';
  const file=createReviewCalendar(days,host+'/hidden?token=secret#private',now);
  const raw=await file.blob.text();
  assert(!/secret|hidden|private#|\uFFFD/.test(raw));
  const parts=raw.split('\r\n');
  assert(parts.every(x=>Buffer.byteLength(x)<=75));
  assert(parts.some(x=>x.startsWith(' ')));
  const full=raw.replace(/\r\n /g,'');
  assert(full.includes('URL:'+host+'/#progress\r\n'));
  assert(full.includes('DESCRIPTION:回到学习记录 '+host+'/#progress\r\n'));
  assert(full.includes('SUMMARY:听页复习 · '+Number.MAX_SAFE_INTEGER+' 题 · '+Number.MAX_SAFE_INTEGER+' 词\r\n'));
  assert(!raw.replaceAll('\r\n','').includes('\n'));
});

test('拒绝伪造计数、旧日期、缺项和带用户名的连接',()=>{
  for(const value of [-1,0.3,1e32,'3\r\nBEGIN:VALARM',false,null,NaN]){
    const days=empty();days[0].words=value;
    assert.throws(()=>createReviewCalendar(days,site,now),/复习安排/);
  }
  const days=empty();days[0].words=1;
  for(const origin of ['mailto:test','https://user:password@listen.example.org/','file:///backup']){
    assert.throws(()=>createReviewCalendar(days,origin,now),/地址/);
  }
  assert.throws(()=>createReviewCalendar(days.slice(1),site,now),/复习安排/);
  assert.throws(()=>createReviewCalendar(days,site,+day(1)),/复习安排/);
});

test('跨夏令时、年界和半小时时区均使用用户本地自然日',async t=>{
  const prior=process.env.TZ;
  t.after(()=>{if(prior===undefined)delete process.env.TZ;else process.env.TZ=prior;});
  for(const [zone,y,m,d,start,end] of [
    ['America/New_York',2026,3,8,'20260308','20260309'],
    ['America/New_York',2026,11,1,'20261101','20261102'],
    ['Asia/Shanghai',2026,12,31,'20261231','20270101'],
    ['Australia/Adelaide',2028,2,29,'20280229','20280301']
  ]){
    process.env.TZ=zone;
    const time=+new Date(y,m-1,d,0,10);
    const days=upcomingWork([],{w:word(new Date(y,m-1,d,23,59))},time);
    const raw=await createReviewCalendar(days,site,time).blob.text();
    assert(raw.includes('DTSTART;VALUE=DATE:'+start+'\r\nDTEND;VALUE=DATE:'+end));
    assert(raw.includes('DTSTAMP:'+new Date(time).toISOString().slice(0,19).replace(/[-:]/g,'')+'Z'));
  }
});
