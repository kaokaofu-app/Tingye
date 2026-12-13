import {mountPronunciation} from './pronunciation.mjs';

// 词典按需一次读入。请求地址不包含英文、中文或个人笔记，各次检索均在本浏览器内完成。
const lexiconUrl=typeof __TY_ASSETS__==='undefined'?'/vendor/exam-glosses-v1.json':__TY_ASSETS__['vendor/exam-glosses-v1.json'];
let pending;
export function getLexicon() {
  if(!pending)pending=fetch(lexiconUrl,{signal:AbortSignal.timeout(10000)})
    .then(async response=>{
      if(!response.ok)throw Error('词典未载入');
      const data=await response.json();
      if(!data?.entries?.study||!data?.forms?.studies)throw Error('词典格式有误');
      return data;
    }).catch(error=>{pending=undefined;throw error;});
  return pending;
}
const plain=word=>String(word).normalize('NFKC').replace(/[’‘]/g,"'").replace(/[‐‑]/g,'-').trim().replace(/\s+/g,' ');
const key=word=>plain(word).toLowerCase();
function item(table,name){
  const value=table&&Object.hasOwn(table,name)&&table[name];
  return typeof value==='string'?value:'';
}
export function suggestions(data,text){
  const term=plain(text),name=term.toLowerCase(),results=[];
  if(!/^[A-Za-z][ A-Za-z'-]{0,119}$/.test(term))return results;
  const add=(label,meaning)=>{
    if(meaning&&meaning.length<=240&&!results.some(r=>r.meaning===meaning))results.push({label,meaning});
  };
  const exact=item(data.entries,term);
  const direct=exact||item(data.entries,name);
  const form=item(data.forms,name);
  if(form&&form!==name){
    const base=item(data.entries,form);
    // “spotted”既可以是动词变形，也能作形容词。两个义项都提供，不把词库释义说成原句翻译。
    if(direct&&/^(adj\.|n\.|adv\.|pron\.)/.test(direct)&&!/的(过去|复数|第三)/.test(direct)){
      add('词典 · '+term,direct);
    }
    add('原形 · '+form,base);
  }
  add('词典 · '+term,direct);
  return results;
}

export function wordHints(form,term,meaning,local=()=>null){
  const pronunciation=form.querySelector('[data-phonetics]');
  const panel=form.querySelector('[data-glosses]');
  const status=panel.querySelector('[role=status]'),list=panel.querySelector('[data-meanings]');
  let turn=0,timer,typed=Boolean(meaning.value),suggested='';
  meaning.addEventListener('input',()=>{typed=true;});
  function available(seq) {
    return turn===seq&&form.isConnected&&form.closest('dialog')?.open&&!meaning.disabled&&form.getAttribute('aria-busy')!=='true';
  }
  function fill(seq,rows) {
    if(!available(seq))return;
    list.replaceChildren();
    const first=rows[0];
    if(first&&!typed&&!meaning.value){meaning.value=first.meaning;suggested=meaning.value;}
    const current=rows.find(r=>meaning.value===r.meaning);
    for(const row of rows){
      if(row===current)continue;
      const button=document.createElement('button');
      button.type='button';
      const label=document.createElement('small');
      label.textContent=row.label;
      const value=document.createElement('span');
      value.textContent=row.meaning;
      button.append(label,value);
      button.title='使用这个释义';
      button.addEventListener('click',()=>{
        if(!available(seq))return;
        meaning.value=row.meaning;suggested=meaning.value;typed=false;
        form.dispatchEvent(new Event('gloss-applied'));
        fill(seq,rows);
        meaning.focus({preventScroll:true});
      });
      list.append(button);
    }
    const source=current?.label.replace(/^词典 · .*$/,'通用词义 · ECDICT');
    status.textContent=!first?'没有找到这个词，可以填入句中的意思。':
      current?(list.childElementCount?source+'　也可选用':'已填入'+(source.startsWith('原形')?' · ':'')+source):'点选释义或自行修改。';
    form.dispatchEvent(new Event('gloss-applied'));
  }
  function lookup(immediate){
    const value=plain(term.value),seq=++turn;
    if(pronunciation)mountPronunciation(pronunciation,value);
    clearTimeout(timer);
    if(!typed&&meaning.value===suggested)meaning.value='';
    suggested='';
    panel.hidden=!value;
    list.replaceChildren();status.textContent='';
    if(!value)return;
    const custom=local(value);
    if(custom)fill(seq,[custom]);
    if(!/^[a-z][a-z '-]{0,119}$/i.test(value)){
      if(!custom)status.textContent='可以自行填写句中的意思。';
      return;
    }
    const query=async()=>{
      if(!available(seq))return;
      if(!custom)status.textContent='正在查词…';
      try{
        const rows=suggestions(await getLexicon(),value);
        if(custom)rows.unshift(custom);
        fill(seq,rows.filter((row,i)=>rows.findIndex(r=>r.meaning===row.meaning)===i).slice(0,3));
      }catch{
        if(!available(seq)||custom)return;
        status.textContent='暂时无法加载词典，可以手动填写。';
        const retry=document.createElement('button');retry.type='button';retry.textContent='重新查词';
        retry.addEventListener('click',()=>lookup(true));list.append(retry);
      }
    };
    if(immediate)query();else timer=setTimeout(query,210);
  }
  term.addEventListener('input',()=>lookup(false));
  if(term.value&&!meaning.value)lookup(true);
}

const pieces=text=>[...text.matchAll(/[A-Za-zÀ-ÖØ-öø-ÿ0-9]+(?:[’'‐‑-][A-Za-zÀ-ÖØ-öø-ÿ0-9]+)*|[\u3400-\u9fff]/gu)];
const tokens=text=>pieces(text).map(match=>key(match[0]));
export function containsTerm(sentence,term) {
  const words=tokens(sentence),query=tokens(term);
  return query.length>0&&words.some((_,i)=>query.every((word,j)=>words[i+j]===word));
}
export function locatePhrase(sentence,text,index) {
  const spans=pieces(sentence),words=spans.map(m=>key(m[0])),query=tokens(text);
  if(!query.length)return null;
  const hits=[];
  for(let i=0;i<words.length;i++)if(query.every((t,j)=>words[i+j]===t))hits.push(i);
  // 同句同词出现多次时以点击位置为准，无法消除歧义就只提供整句原声。
  const from=hits.includes(index)?index:hits.length===1?hits[0]:-1;
  if(from<0)return null;
  const to=from+query.length,final=spans[to-1];
  return {from,to,count:spans.length,left:spans[from].index,right:final.index+final[0].length};
}

// 只找点击处相邻的 2–4 个单词。跨标点、跨分句的拼接都不作为搭配。
export function nearbyPhrases(data,sentence,term,wordIndex,offset){
  const spans=pieces(sentence),words=spans.map(m=>key(m[0]));
  const pos=Number.isInteger(offset)?spans.findIndex(x=>x.index===offset):wordIndex;
  const focus=locatePhrase(sentence,term,pos);
  if(!focus||focus.to!==focus.from+1)return [];
  const matches=[];
  for(let size=4;size>=2;size--){
    for(let i=Math.max(0,focus.from-size+1);i<=focus.from&&i+size<=spans.length;i++){
      const start=spans[i].index,last=spans[i+size-1];
      const raw=sentence.slice(start,last.index+last[0].length);
      const asWritten=words.slice(i,i+size);
      if(key(raw)!==asWritten.join(' ')||raw.length>90)continue;
      const root=asWritten.map(w=>item(data.forms,w)||w);
      for(const base of new Set([asWritten.join(' '),root.join(' ')])){
        const meaning=item(data.entries,base);
        if(!meaning||meaning.length>240||['to be','to do','be a','it is','there be'].includes(base))continue;
        if(!matches.some(x=>x.base===base)){
          matches.push({term:plain(raw),base,meaning,start,from:i});
        }
        if(matches.length>=2)return matches;
        break;
      }
    }
  }
  return matches;
}
export function wordRange(line,clock,text,index) {
  if(!line||!Array.isArray(clock)||!Number.isFinite(line.start)||!Number.isFinite(line.end))return null;
  const hit=locatePhrase(line.en,text,index);
  if(!hit||hit.count*2!==clock.length)return null;
  const start=clock[hit.from*2],end=clock[hit.to*2-1];
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<0||end<=start||line.start+end/100>line.end+.2)return null;
  const a=Math.max(line.start,line.start+start/100-.04), b=Math.min(line.end,line.start+end/100+.06);
  return b>a?[a,b]:null;
}

