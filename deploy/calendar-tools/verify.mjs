// 只在开发环境用第三方实现解析我们自己生成的日程。不要把该工具作为用户文件上传接口。
import assert from 'node:assert/strict';
import {readFileSync,statSync} from 'node:fs';
import ICAL from 'ical.js';
import {createReviewCalendar} from '../../public/calendar-plan.mjs';
import {upcomingWork} from '../../public/learning-metrics.mjs';

function inspect(raw) {
  const calendar = new ICAL.Component(ICAL.parse(raw));
  assert.equal(calendar.name,'vcalendar');
  assert.equal(calendar.getFirstPropertyValue('version'),'2.0');
  const events = calendar.getAllSubcomponents('vevent');
  assert(events.length > 0 && events.length <= 7);
  assert.equal(events.length,calendar.getAllSubcomponents().length);
  const ids = new Set();
  for (const part of events) {
    const event = new ICAL.Event(part);
    assert(event.startDate.isDate && event.endDate.isDate);
    assert.equal(event.duration.toSeconds(),86400);
    assert.equal(part.getFirstPropertyValue('dtstamp').zone.tzid,'UTC');
    assert.equal(part.getFirstPropertyValue('transp'),'TRANSPARENT');
    assert.equal(part.getFirstPropertyValue('class'),'PRIVATE');
    assert.equal(part.getAllSubcomponents().length,0);
    assert(!event.isRecurring() && !ids.has(event.uid));
    ids.add(event.uid);
    assert.match(event.summary,/^听页复习 · (?:\d+ 题(?: · \d+ 词)?|\d+ 词)$/);
    const url = new URL(part.getFirstPropertyValue('url'));
    assert.equal(url.href,url.origin+'/#progress');
    assert.equal(event.description,'回到学习记录 '+url.href);
  }
  return events.map(x=>new ICAL.Event(x));
}

const paths=process.argv.slice(2);
if (paths.length) {
  for (const path of paths) {
    assert(path.endsWith('.ics') && statSync(path).size <= 16384);
    const events = inspect(readFileSync(path,'utf8'));
    console.log('ical.js accepted browser download:',events.length,'all-day event(s)');
  }
} else {
  const now = new Date(2028,1,28,13).getTime();
  const week=upcomingWork([],{},now);
  week[1].exercises=3;
  week[1].words=17;
  week[2].words=2;
  const site='https://'+'a'.repeat(60)+'.example.org';
  const {blob}=createReviewCalendar(week,site,now);
  const events=inspect(await blob.text());
  assert.deepEqual(events.map(e=>e.startDate.toString()),['2028-02-29','2028-03-01']);
  assert.deepEqual(events.map(e=>e.summary),['听页复习 · 3 题 · 17 词','听页复习 · 2 词']);
  assert(events.every(e=>e.description.endsWith(site+'/#progress')));
  console.log('ical.js accepted leap-year dates, folded URL and summary');
}
