// 按需索引英文，不把检索词、生词本、错题或听过的课发给搜索服务。
import MiniSearch from './vendor/minisearch.mjs';
const clean=value=>value.normalize('NFKC').replace(/[’‘]/g,"'").replace(/[‐‑]/g,'-').toLowerCase();
const terms=value=>clean(value).match(/[a-zà-öø-ÿ0-9]+(?:['-][a-zà-öø-ÿ0-9]+)*/g)||[];
const spans=en=>[...en.matchAll(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]+(?:[’‘'‐‑-][A-Za-zÀ-ÖØ-öø-ÿ0-9]+)*/gu)];

// 只将词形表中确实存在的变体归到同一个词，不根据后缀猜测词义。
export async function indexExamples(corpus,forms={}){
  const lemma=w=>Object.hasOwn(forms,w)&&/^[a-z][a-z'-]*$/.test(forms[w])?forms[w]:w;
  const records=[];
  const index=new MiniSearch({fields:['en'],tokenize:terms,processTerm:lemma});
  for(const item of corpus){
    for(const [line,start,end,en,from] of item.rows){
      if(!en||!Number.isFinite(start)||!Number.isFinite(end)||end<=start||start<0)continue;
      records.push({id:records.length,en,line,start,end,from,item});
    }
  }
  // 分批建索引。低端手机仍能收起搜索和切换页面，取消后的操作不会自动发声。
  await index.addAllAsync(records,{chunkSize:220});
  function query(text,omit){
    const target=terms(text.slice(0,120)),total=target.length;
    if(!total||total>14)return {matches:[],alternatives:[]};
    const words=target.map(lemma);
    const term=target.join(' ');
    const results=index.search(term,{combineWith:'AND'});
    const matches=[],deferred=[],repeated=new Set(),used=new Set();
    for(const {id} of results){
      const record=records[id];
      if(omit&&((record.item.id===omit.id&&String(record.line)===String(omit.line))||omit.en===record.en))continue;
      const key=clean(record.en).trim();
      if(repeated.has(key))continue;
      const parts=spans(record.en);
      const list=parts.map(x=>clean(x[0])),roots=list.map(lemma);
      // 多词查询要求连续出现。分散在句中的单词不是所搜词组。
      let pos=list.findIndex((_,i)=>target.every((w,j)=>list[i+j]===w));
      const exact=pos!==-1;
      if(!exact)pos=roots.findIndex((_,i)=>words.every((w,j)=>roots[i+j]===w));
      if(pos<0)continue;
      const last=parts[pos+total-1];
      const row={...record,left:parts[pos].index,right:last.index+last[0].length,exact};
      (exact?matches:deferred).push(row);
      repeated.add(key);
    }
    // 首先给出与输入完全一致的原词，再给不同资料里的变形，避免同一位说话人占满一屏。
    const distinct=rows=>{
      const fresh=[],rest=[];
      for(const r of rows){
        (used.has(r.item.id)?rest:fresh).push(r);
        used.add(r.item.id);
      }
      return fresh.concat(rest);
    };
    const alternatives=!matches.length&&!deferred.length&&total===1&&term.length>2&&term.length<42?
      index.autoSuggest(term,{prefix:true,fuzzy:term.length>4?.21:false,maxFuzzy:2}).slice(0,4).map(x=>x.suggestion):[];
    return {matches:[...distinct(matches),...distinct(deferred)],alternatives};
  }
  return {query,length:records.length};
}
