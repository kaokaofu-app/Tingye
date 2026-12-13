// 本机题库不复用正式真题的编号、成绩与错题键。导入内容始终作为文本，拒绝引用外部网址的媒体。
import {Parser} from './vendor/papaparse.mjs';
export const fields=['题目','A','B','C','D','答案','解析','材料','原文','开始秒'];
const aliases=['question','a','b','c','d','answer','explanation','passage','transcript','start'];
const clean=(x,limit=4000)=>{
  if(x==null)return '';
  if(!['string','number'].includes(typeof x))throw Error('请使用纯文本或数字');
  const s=String(x).trim();
  if(s.length>limit||/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(s))throw Error('文字过长或含有控制字符');
  return s;
};
function fromSheet(text){
  const data=[];
  const delimiter=text.split('\n',1)[0].includes('\t')?'\t':',';
  // 先拦截明显不属于试题表格的超长行，避免解析器为每个空格子都创建对象。
  let separators=0,lines=0;
  for(const c of text){
    if(c==='\n'&&++lines>30000||c===delimiter&&++separators>90000)
      throw Error('分隔符或换行过多，请检查文件格式。');
  }
  const parser=new Parser({delimiter,fastMode:false,newline:'\n',
    step({data:[row],errors}){
      if(errors.length)throw Error('请检查第 '+(data.length+1)+' 行附近的引号。');
      if(!row.some(x=>x.trim()))return;
      if(row.length>16||data.length>300)throw Error('每份题库最多 300 题、16 列。');
      data.push(row);
    }});
  parser.parse(text);
  if(!data.length)throw Error('没有读到试题。');
  const columns=data[0].map(v=>v.trim().toLowerCase());
  const order=fields.map((key,i)=>columns.findIndex(x=>x===key.toLowerCase()||x===aliases[i]||(i===0&&x==='题干')));
  const hasHeader=order[0]>=0&&order[5]>=0;
  if(hasHeader&&order.some((at,i)=>at>=0&&columns.some((x,j)=>j!==at&&
    (x===fields[i].toLowerCase()||x===aliases[i]||(i===0&&x==='题干')))))
    throw Error('存在重复列名，请检查表头。');
  if(hasHeader)data.shift();
  return data.map((row,i)=>{
    if(row.length!==columns.length)throw Error(`第 ${i+1} 题列数不一致。含英文逗号的内容请用双引号包住。`);
    const read=n=>row[hasHeader?order[n]:n];
    return {question:read(0),options:[1,2,3,4].map(n=>read(n)??''),answer:read(5),
      explanation:read(6),passage:read(7),transcript:read(8),start:read(9)};
  });
}
export function parseQuestions(text,meta={}){
  if(typeof text!=='string'||text.length>2_000_000)throw Error('题库文本请限制在 2 MB 以内。');
  // 表格尾部的制表符表示空白列，不能用 trim() 把最后一题的空列删掉。
  text=text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n').replace(/^(?:[ \t]*\n)+/,'');
  if(!text.trim())throw Error('请粘贴题目或选择文件。');
  let rows;
  if(/^\s*[\[{]/.test(text)){
    let doc;
    try{doc=JSON.parse(text);}catch{throw Error('JSON 格式错误，请检查引号、逗号和括号。');}
    rows=Array.isArray(doc)?doc:doc?.questions;
    if(typeof doc?.title==='string')meta.title=clean(doc.title,80);
    if(['高中','大学','通用'].includes(doc?.level))meta.level=doc.level;
  }else rows=fromSheet(text);
  if(!Array.isArray(rows)||!rows.length||rows.length>300)throw Error('一份题库应包含 1 到 300 题。');
  const seen=new Set();
  return rows.map((item,i)=>{
    try{
      if(!item||typeof item!=='object'||Array.isArray(item))throw Error('应为题目对象');
      const question=clean(item.question??item.stem),passage=clean(item.passage,30000);
      const transcript=clean(item.transcript,16000),explanation=clean(item.explanation,10000);
      let answer=clean(item.answer,500);
      if(!question||!answer)throw Error('需要题目和答案');
      const raw=item.options??[];
      if(!Array.isArray(raw)||raw.length>6)throw Error('选项应为数组，最多六项');
      const options=raw.map(x=>clean(x,1500));
      while(options.length&&!options.at(-1))options.pop();
      if(options.length){
        if(options.length<2||options.includes('')||new Set(options).size!==options.length)throw Error('选项不能缺失或重复');
        answer=answer.toUpperCase();
        if(!/^[A-F]$/.test(answer)||answer.charCodeAt(0)-65>=options.length)throw Error('答案必须是现有选项的字母');
      }else if(answer.includes('|')&&answer.split('|').some(x=>!x.trim()))throw Error('填空题备选答案不能为空');
      const at=clean(item.start,16);
      if(at&&(!/^\d+(\.\d+)?$/.test(at)||Number(at)>86400))throw Error('开始秒应为 0 至 86400 的秒数');
      const start=at?Number(at):null;
      const key=JSON.stringify([question,options,passage,transcript,start]);
      if(seen.has(key))throw Error('与前面题目重复');
      seen.add(key);
      return {question,options,answer,explanation,passage,transcript,start};
    }catch(e){throw Error(`第 ${i+1} 题，${e.message}。`);}
  });
}
export function correct(q,answer){
  const norm=s=>s.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase();
  return !!answer?.trim()&&q.answer.split('|').some(value=>norm(value)===norm(answer));
}

// 题面、配音与进度在同一数据库内分开存储。答一个空只重写进度，避免反复复制大音频。
export function database(){
  return new Promise((resolve,reject)=>{
    const req=indexedDB.open('tingye.personal-papers.v1',1);
    req.onupgradeneeded=()=>{for(const store of ['sheets','media','progress'])req.result.createObjectStore(store);};
    req.onerror=()=>reject(req.error);
    req.onsuccess=()=>{const db=req.result;db.onversionchange=()=>db.close();resolve(db);};
  });
}
export function transaction(db,stores,mode,action){
  return new Promise((resolve,reject)=>{
    const tx=db.transaction(stores,mode);
    let problem;
    tx.onabort=()=>reject(problem||tx.error||Error('保存没有完成。'));
    tx.oncomplete=()=>resolve(request?.result);
    const stop=message=>{problem=Error(message);tx.abort();};
    let request;
    try{request=action(name=>tx.objectStore(name),stop);}
    catch(error){problem=error;tx.abort();}
  });
}
export const get=(db,store,id)=>transaction(db,[store],'readonly',s=>id?s(store).get(id):s(store).getAll());
export async function savePaper(db,{title,level,questions,audio}){
  // 确保用户导出后仍能按同一上限导回。CSV 转义和旧编码转 UTF-8 可能增大文件。
  if(new Blob([JSON.stringify({title,level,questions})]).size>2_000_000)
    throw Error('转换后的题库超过 2 MB，无法完整备份。请把试题拆成两份再导入。');
  const source=JSON.stringify([level,questions,audio&&[audio.name,audio.size,audio.lastModified]]);
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(source));
  const id=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
  const data={id,title,level,questions,audio:audio?.name||'',created:Date.now()};
  await transaction(db,['sheets','media','progress'],'readwrite',(s,stop)=>{
    const check=s('sheets').getKey(id);
    check.onsuccess=()=>{
      if(check.result)return stop('这份题库已在本机，请从列表打开。');
      s('sheets').add(data,id);
      if(audio)s('media').add(audio,id);
      s('progress').add({id,revision:0,answers:{},submitted:false,order:questions.map((_,i)=>i)},id);
    };
  });
  return id;
}
export function saveProgress(db,next){
  return transaction(db,['progress'],'readwrite',(s,stop)=>{
    const store=s('progress'),check=store.get(next.id);
    check.onsuccess=()=>{
      if(check.result?.revision!==next.revision-1)return stop('另一窗口已修改这份题，请刷新后继续。');
      store.put(next,next.id);
    };
  });
}
export function removePaper(db,id,revision){
  return transaction(db,['sheets','progress','media'],'readwrite',(s,stop)=>{
    const check=s('progress').get(id);
    check.onsuccess=()=>{
      if(check.result?.revision!==revision)return stop('题库已变化，请刷新后再操作。');
      for(const name of ['sheets','progress','media'])s(name).delete(id);
    };
  });
}
