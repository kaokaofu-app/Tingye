// 仅序列化一周内的本地日期与计数。禁止接收题干、词条、笔记或完整页面地址作为正文。
const utf8 = new TextEncoder();
const dayIds = new Map();
const pad = n => String(n).padStart(2,'0');
const ymd = d => String(d.getFullYear()) + pad(d.getMonth()+1) + pad(d.getDate());
const validCount = n => Number.isSafeInteger(n) && n >= 0;

// RFC 5545 §3.1 按 UTF-8 字节折行。续行的前导空格也占一个字节，不能拆开多字节字符。
function fold(line) {
  if (utf8.encode(line).length <= 75) return line;
  let output = '', width = 0;
  for (const char of line) {
    const bytes = utf8.encode(char).length;
    if (width + bytes > 75) {
      output += '\r\n ';
      width = 1;
    }
    output += char;
    width += bytes;
  }
  return output;
}

// 同一标签页反复导出当天安排时沿用匿名 UID。只在内存保留这周的事件，不生成跨设备用户标识。
function uid(date) {
  if (!dayIds.has(date)) {
    // 局域网 HTTP 上 randomUUID 可能不可用，getRandomValues 仍可生成 UUID v4。
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    dayIds.set(date,Array.from(bytes,(byte,i) =>
      ([4,6,8,10].includes(i)?'-':'') + byte.toString(16).padStart(2,'0')).join(''));
  }
  return dayIds.get(date);
}

export function createReviewCalendar(days, origin, now=Date.now()) {
  const site = new URL(origin);
  if (!['http:','https:'].includes(site.protocol) || site.username || site.password) throw Error('无效的听页地址。');
  const link = site.origin + '/#progress';
  const today = new Date(now);
  if (!Array.isArray(days) || days.length !== 7 || !Number.isSafeInteger(now) ||
      !(today.getFullYear() >= 1000 && today.getFullYear() < 9999)) throw Error('无法读取这周的复习安排。');
  // 全天事件使用本地日历日期，结束日期不包含在内。夏令时切换时，一天未必是 24 小时。
  const dates = Array.from({length:8},(_,i)=>new Date(today.getFullYear(),today.getMonth(),today.getDate()+i));
  const week = dates.map(ymd);
  for (const date of dayIds.keys()) if (!week.slice(0,7).includes(date)) dayIds.delete(date);
  const stamp = today.toISOString().slice(0,19).replace(/[-:]/g,'') + 'Z';
  const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Tingye//Review Plan 1.0//ZH','CALSCALE:GREGORIAN'];
  let count = 0;
  for (let i=0; i<days.length; i++) {
    const {date,exercises,words} = days[i] ?? {};
    if (date !== dates[i].getTime() || !validCount(exercises) || !validCount(words)) throw Error('复习安排已变化，请刷新后再试。');
    if (!exercises && !words) continue;
    const detail = [exercises && exercises+' 题',words && words+' 词'].filter(Boolean).join(' · ');
    // URL 单独给支持链接的客户端，描述补给只显示备注的日历。没有邀请、参与人或预设提醒。
    lines.push('BEGIN:VEVENT','UID:'+uid(week[i]),'DTSTAMP:'+stamp,
      'DTSTART;VALUE=DATE:'+week[i],'DTEND;VALUE=DATE:'+week[i+1],
      'SUMMARY:听页复习 · '+detail,'DESCRIPTION:回到学习记录 '+link.replace(/[\\,;]/g,'\\$&'),
      'URL:'+link,'TRANSP:TRANSPARENT','CLASS:PRIVATE','END:VEVENT');
    count++;
  }
  if (!count) return null;
  lines.push('END:VCALENDAR','');
  const blob = new Blob([lines.map(fold).join('\r\n')],{type:'text/calendar;charset=utf-8'});
  return {blob,count,filename:'听页复习计划-'+week[0]+'.ics'};
}
