import {VTTParser,SRTParser} from './vendor/captions.mjs';
import {alignDictation} from './dictation-alignment.mjs';

export const captionLimit=2*1024*1024;
const maxCues=10000,han=/\p{Script=Han}/u,english=/[a-z]/i;
const entities={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',lrm:'',rlm:''};
// 只解码为纯文本。字幕中的标记、样式、时间注解、URL 均不交给浏览器的 HTML 解析器。
function plain(text){
  return text.replace(/<br\s*\/?>/gi,'\n').replace(/<[^<>\n]{1,300}>|\{\\[^{}\n]{0,150}\}/gu,'')
    .replace(/\\[Nn]/g,'\n').replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,6});/gi,(all,id)=>{
      if(id[0]!=='#')return entities[id.toLowerCase()]??all;
      const n=id[1].toLowerCase()==='x'?parseInt(id.slice(2),16):Number(id.slice(1));
      return n>0&&n<=0x10ffff&&(n<0xd800||n>0xdfff)?String.fromCodePoint(n):'';
    }).replace(/[\x00-\x08\x0B-\x1F\u202a-\u202e\u2066-\u2069]/g,'');
}
export function decodeCaptions(bytes){
  if(!bytes.byteLength||bytes.byteLength>captionLimit)throw Error('请选择非空、大小不超过 2 MB 的字幕。');
  const data=new Uint8Array(bytes),[a,b]=data;
  const bom=a===255&&b===254?'utf-16le':a===254&&b===255?'utf-16be':'';
  for(const encoding of bom?[bom]:['utf-8','gb18030']){
    try{
      const text=new TextDecoder(encoding,{fatal:true}).decode(data);
      if(!text.includes('\0'))return {text,encoding};
    }catch{/* 旧版中文 SRT 可能使用 GBK，错误字节不得静默转换为替代字符。 */}
  }
  throw Error('无法识别字幕编码，请另存为 UTF-8 后重试。');
}
function splitCaption(text){
  const en=[],zh=[];
  for(const raw of plain(text).split('\n')){
    const line=raw.trim();
    if(!line)continue;
    // 普通双语字幕通常按行分开。同一行只在有明确中英文边界时分开，保留中文里的英文人名。
    if(han.test(line)){
      const pair=line.match(/^([^\p{Script=Han}]+?[.?!])\s*([\p{Script=Han}].*)$/u);
      const reverse=line.match(/^(.+[。？！])\s*([A-Za-z][^\p{Script=Han}]*)$/u);
      if(pair&&english.test(pair[1])){en.push(pair[1]);zh.push(pair[2]);}
      else if(reverse){zh.push(reverse[1]);en.push(reverse[2]);}
      else zh.push(line);
    }else en.push(line);
  }
  return {en:en.join(' '),zh:zh.join(' ')};
}

export async function parseCaptions(text,kind,signal){
  const ext=String(kind).toLowerCase().split('.').pop();
  if(!['vtt','srt'].includes(ext))throw Error('请选择 .srt 或 .vtt 字幕。');
  if(typeof text!=='string'||!text.trim()||text.length>captionLimit)throw Error('字幕为空或内容过长。');
  const vtt=ext==='vtt';
  const data=text.replace(/^\ufeff/,'').replace(/\r\n?/g,'\n').trim();
  if(vtt&&!/^WEBVTT(?:[ \t][^\n]*)?(?:\n|$)/.test(data))throw Error('WebVTT 字幕的第一行需要 WEBVTT 标识。');
  const rows=[];
  let invalid=0,merged=0,number=0;
  const parser=vtt?new VTTParser():new SRTParser();
  await parser.init({strict:false,errors:false,onCue:cue=>{
    const parts=splitCaption(cue.text);
    if(parts.en||parts.zh)rows.push({start:cue.startTime,end:cue.endTime,...parts});
  }});
  // 逐块喂给上游，同步丢弃不用于学习的布局块。坏时间戳和倒序时间不能滑入上一句正文。
  const blocks=data.split(/\n[ \t]*\n+/);
  if(blocks.length>maxCues+1000)throw Error('字幕段过多，请拆成不超过 10,000 句的片段。');
  for(let block of blocks){
    if(signal?.aborted)throw new DOMException('已取消','AbortError');
    if(++number%500===0)await new Promise(resolve=>setTimeout(resolve,0));
    block=block.trim();
    if(!block)continue;
    if(block.length>5000)throw Error('单条字幕过长，请检查字幕段之间是否保留空行。');
    if(vtt&&/^(?:NOTE|STYLE|REGION)(?:\s|$)/.test(block))continue;
    const lines=block.split('\n').map(line=>line.trim());
    if(vtt&&number===1){
      lines.shift();
      if(!lines.some(line=>line.includes('-->')))continue;
    }
    if(!lines[0]?.includes('-->'))lines.shift(); // 可选的序号、WebVTT 标识符。
    if(!lines[0]?.includes('-->')||lines.length<2){invalid++;continue;}
    if(lines.slice(1).some(line=>/^\d[\d:.,]*\s*-->/.test(line)))throw Error('时间行之间缺少空行，请检查字幕分段。');
    const [first,last,...extra]=lines.shift().split('-->');
    if(extra.length||!last||first.length>32||last.length>500){invalid++;continue;}
    const before=rows.length;
    parser.parse(first.trim()+' --> '+last.trim().split(/\s+/,1)[0],2);
    for(const line of lines)parser.parse(line,3);
    parser.parse('',4);
    if(rows.length===before)invalid++;
    if(rows.length>maxCues)throw Error('字幕超过 10,000 句，请分段后重试。');
  }
  if(!rows.length)throw Error('没有可播放的字幕，请检查时间戳和文件格式。');
  rows.sort((a,b)=>a.start-b.start||a.end-b.end);
  const result=[];
  for(const row of rows){
    const prev=result.at(-1);
    if(!prev||prev.start!==row.start||prev.end!==row.end){result.push(row);continue;}
    // 部分双语文件按同一时间分别放置中英文，合为一行，避免来回播放同一段。
    for(const lang of ['en','zh'])if(row[lang]&&prev[lang]!==row[lang])
      prev[lang]=prev[lang]?prev[lang]+' '+row[lang]:row[lang];
    if(prev.en.length+prev.zh.length>5000)throw Error('同一时间的重复字幕过长，请检查时间戳。');
    merged++;
  }
  return {rows:result,invalid,merged};
}

export function fitCaptions(parsed,duration){
  if(!Number.isFinite(duration)||duration<=0)throw Error('无法读取音频时长。');
  let skipped=0,trimmed=0,overlap=0,through=0;
  const rows=[];
  for(const cue of parsed.rows){
    const end=Math.min(cue.end,duration);
    if(cue.start<0||!Number.isFinite(cue.start)||!Number.isFinite(end)||end-cue.start<.08){skipped++;continue;}
    if(end!==cue.end)trimmed++;
    if(cue.start<through)overlap++;
    through=Math.max(through,end);
    rows.push({...cue,end,through});
  }
  if(!rows.length)throw Error('字幕时间与音频无法对齐，请改选配套文件。');
  return {rows,skipped,trimmed,overlap};
}

// 连播时优先最近开始且未结束的一句。两段之间的静音没有“正在朗读”的句子。
export function cueAt(rows,time){
  let lo=0,hi=rows.length;
  while(lo<hi){
    const mid=(lo+hi)>>>1;
    if(rows[mid].start<=time)lo=mid+1;
    else hi=mid;
  }
  let current=-1;
  for(let i=lo-1;i>=0&&rows[i].through>time;i--)if(rows[i].end>time){current=i;break;}
  const next=rows[lo]?.start??Infinity;
  return {current,near:current<0?Math.max(0,lo-1):current,change:Math.min(next,rows[current]?.end??Infinity)};
}
export const termPattern=/\p{Script=Latin}[\p{Script=Latin}\p{M}]*(?:['‘’‐‑-][\p{Script=Latin}\p{M}]+)*/gu;
export function localDictation(original,written){
  const words=text=>text.match(/[\p{L}\p{N}\p{M}]+(?:['‘’‐‑-][\p{L}\p{N}\p{M}]+)*/gu)??[];
  const ref=words(original),attempt=words(written);
  if(!attempt.length)return null;
  const changes=alignDictation(ref,attempt,{preferMatches:true,replacement:'wrong',
    normalize:word=>word.normalize('NFKC').toLowerCase().replace(/[‘’]/g,"'").replace(/[‐‑]/g,'-')});
  if(!changes)throw Error('这句内容太长，请先核对分句。');
  return changes;
}
