import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { existingFileUnder } from './library.mjs';
import { arrangePaper } from './question-layout.mjs';
import { readingSource } from '../public/paper-tutor.mjs';
import { skillIndex } from './skill-index.mjs';

const paperId = /^cet[46]-\d{4}-\d{2}-[123]$/;

// 只缓存当前服务所用的发布目录，避免不同站点和本地私有题面混用。
// 同一套卷的题面、原句回放和讲题共用解析结果。同一时刻只读一次磁盘，出错可重试。
export function createPaperRepository(root, immutable = false) {
  const entries = new Map();
  // 每次换发布目录都会创建新实例。白名单只在这一版本内共享，不与本机私有题库混用。
  let scope;
  const resource=(pathname,published)=>{
    if(!immutable||!published)return paperResource(root,pathname,published);
    if(!scope)scope=publication(path.join(root,'published-papers')).catch(error=>{scope=null;throw error;});
    return scope.then(allowed=>paperResource(root,pathname,true,allowed));
  };
  return function read(pathname, published) {
    const catalog = pathname === '/api/papers' || pathname === '/api/papers/review' || pathname==='/api/papers/skills';
    const keep = immutable && published;
    if (!catalog && (!keep || !pathname.startsWith('/api/papers/'))) {
      return resource(pathname, published);
    }
    const key = (published ? 'published:' : 'local:') + pathname;
    const entry = entries.get(key);
    if (entry && entry.expires > Date.now()) return entry.request;
    const current = {expires: Infinity};
    current.request = resource(pathname, published).then(result => {
      // 无效地址不占常驻缓存。本机允许修改和重新导入题库。
      if (!result) entries.delete(key);
      else if (!keep) current.expires = Date.now() + (pathname==='/api/papers/review'?15000:3000);
      return result;
    }, error => { entries.delete(key); throw error; });
    entries.set(key, current);
    return current.request;
  };
}

async function catalogRows(base) {
  const source = await existingFileUnder(base, ['catalog.json']);
  if (!source) return [];
  const rows = JSON.parse(await readFile(source.file, 'utf8'));
  if(!Array.isArray(rows))throw new Error('试卷目录格式错误');
  const seen=new Set();
  return rows.filter(row=>{
    if(typeof row?.id!=='string'||!paperId.test(row.id)||seen.has(row.id))return false;
    seen.add(row.id);
    return true;
  });
}

// 没有出现在公开目录中的旧试卷和哈希文件，即使仍在磁盘上也不能通过链接对外读取。
// 资源集合按实际题面引用生成，首次打开原卷才读，不增加真题目录首屏的 I/O。
async function publication(base) {
  const rows=await catalogRows(base);
  const ids=new Set(rows.filter(row=>!row.unavailable).map(row=>row.id));
  let media;
  async function scan(){
    const assets=new Set(),queue=ids.values();
    await Promise.all(Array.from({length:4},async()=>{
      for(const id of queue){
        const file=await existingFileUnder(base,[id+'.json']);
        if(!file)continue;
        const raw=await readFile(file.file,'utf8');
        let data;
        try {data=JSON.parse(raw);} catch {continue;}
        if(data?.id!==id)continue;
        for(const match of raw.matchAll(/\/paper-files\/([a-f0-9]{40,64}\.(?:pdf|mp3|md))(?=["?#])/g))assets.add(match[1]);
      }
    }));
    return assets;
  }
  return {rows,ids,assets:()=>media??=scan().catch(error=>{media=null;throw error;})};
}

async function readCatalog(base, published, rows) {
  // 新发布包已写入可考科目。仅本地旧目录需要逐卷核对，不能按套数推断有无听力。
  return Promise.all(rows.map(async row => {
    if (published && typeof row.hasListening === 'boolean') return row;
    try {
      const file = await existingFileUnder(base, [row.id + '.json']);
      if (!file) return {...row, unavailable: true};
      const data = JSON.parse(await readFile(file.file, 'utf8'));
      const material = data.listening?.materialPaper || data.id;
      const hasListening = Object.keys(data.listening?.keys || {}).length === 25 &&
        data.listening.blocks?.flatMap(block => block.questions).length === 25;
      return {...row, hasListening, ...(hasListening ? {material} : {})};
    } catch {
      return {...row, unavailable: true};
    }
  }));
}

// 所有人下载同一份题目索引。浏览器在本地计算题型表现，不上传谁做过哪份试卷、错了哪一题。
// 错题本只需一句上下文，避免进入页面就请求 72 份正文、完整解析和 PDF。
export function paperOutline(paper) {
  const questions=paper.reading.blocks.flatMap(b=>b.questions);
  const prompts={};
  for(const q of questions){
    const n=q.n;
    if(!Number.isInteger(n)||n<26||n>55||!q.stem || q.key!==paper.reading.keys[n])return null;
    if(n>=36){prompts[n]=q.stem;continue;}
    const excerpt=readingSource(paper,n)?.excerpts[0]?.text || '';
    const mark=new RegExp('(?:〔'+n+'〕|_+\\s*'+n+'\\s*_+|【'+n+'】|\\b'+n+'\\b(?!\\s*%))');
    const at=excerpt.search(mark);
    if(at<0){prompts[n]=q.stem;continue;}
    const left=excerpt.slice(0,at),right=excerpt.slice(at).replace(mark,'_____');
    const previous=left.length<=64?left:'…'+left.slice(-64).replace(/^\S* /,'');
    const after=right.length<=77?right:right.slice(0,77).replace(/\s\S*$/,'')+'…';
    prompts[n]=(previous+after).replace(/(?:〔\d{2}〕|【\d{2}】|_+\s*\d{2}\s*_+)/g,'___');
  }
  const keys={...paper.listening?.keys,...paper.reading.keys};
  const count=Object.keys(keys).length;
  if(![30,55].includes(count)||Object.keys(prompts).length!==30)return null;
  const answers=Array.from({length:count},(_,i)=>keys[56-count+i]).join('');
  if(answers.length!==count||!/^[A-Z]+$/.test(answers))return null;
  return {answers,prompts};
}

async function learningIndex(base,rows,skills=false) {
  rows=rows.filter(row=>!row.unavailable);
  const result={};
  for(let i=0;i<rows.length;i+=4){
    // 限制并发读取数，单份记录损坏时其余套卷仍可分析。
    await Promise.all(rows.slice(i,i+4).map(async ({id})=>{
      if(!paperId.test(id))return;
      const file=await existingFileUnder(base,[id+'.json']);
      if(!file)return;
      try{
        const data=JSON.parse(await readFile(file.file,'utf8'));
        const item=data.id===id && (skills?skillIndex(arrangePaper(data)):paperOutline(data));
        if(item) result[id]=item;
      }catch{ /* 缺失的卷在前端单独提示，不能把它算成零分。 */ }
    }));
  }
  return Object.fromEntries(rows.filter(row=>Object.hasOwn(result,row.id)).map(row=>[row.id,result[row.id]]));
}

export async function paperResource(root, pathname, published = false, scope) {
  // 公网只读发布包中单独列出的试卷。本机题库不会因配置域名而公开。
  const base = path.join(root, published ? 'published-papers' : 'private-papers');
  if(published)scope??=await publication(base);
  if (pathname === '/api/papers') {
    return {data: await readCatalog(base, published,scope?.rows??await catalogRows(base))};
  }
  if (pathname === '/api/papers/review') return {data:await learningIndex(base,scope?.rows??await catalogRows(base))};
  if (pathname === '/api/papers/skills') return {data:await learningIndex(base,scope?.rows??await catalogRows(base),true)};
  const paper = /^\/api\/papers\/(cet[46]-\d{4}-\d{2}-[123])$/.exec(pathname);
  if (paper) {
    if(scope&&!scope.ids.has(paper[1]))return null;
    const file = await existingFileUnder(base,[paper[1]+'.json']);
    if(file){
      const data=JSON.parse(await readFile(file.file,'utf8'));
      if(data?.id===paper[1])return {data:arrangePaper(data)};
    }
  }
  const asset = /^\/paper-files\/([a-f0-9]{40,64}\.(?:pdf|md|mp3))$/.exec(pathname);
  if (asset) {
    if(scope&&!(await scope.assets()).has(asset[1]))return null;
    const file = await existingFileUnder(base,['assets',asset[1]]);
    if (file) return {file,type:asset[1].endsWith('.pdf')?'application/pdf':asset[1].endsWith('.mp3')?'audio/mpeg':'text/plain; charset=utf-8'};
  }
  return null;
}
