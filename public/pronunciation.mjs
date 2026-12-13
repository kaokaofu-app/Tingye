// 数据始终从同一个公开静态地址按需读取，输入的词不会进入请求地址。
const url=typeof __TY_ASSETS__==='undefined'?'/vendor/pronunciation-v1.json':__TY_ASSETS__['vendor/pronunciation-v1.json'];
const turns=new WeakMap();
let pending;

async function dictionary(){
  pending??=fetch(url,{signal:globalThis.AbortSignal?.timeout?.(10000)})
    .then(async response=>{
      if(!response.ok)throw Error('发音词典未载入');
      const data=await response.json();
      if(data?.version!==1||data.source!=='CMUdict'||!Array.isArray(data.entries?.study))throw Error('词典格式不正确');
      return data.entries;
    }).catch(error=>{pending=undefined;throw error;});
  return pending;
}

// 只把 CMU 已给出的音素换成通用美式宽式 IPA 记号。AH、ER 的弱读与
// 重读不能混同。保留 0/1/2 原标注，不从拼写推断读音或辅音分界。
const consonants={
  B:'b',CH:'tʃ',D:'d',DH:'ð',F:'f',G:'ɡ',HH:'h',JH:'dʒ',K:'k',L:'l',M:'m',N:'n',
  NG:'ŋ',P:'p',R:'ɹ',S:'s',SH:'ʃ',T:'t',TH:'θ',V:'v',W:'w',Y:'j',Z:'z',ZH:'ʒ'
};
const vowels={
  AA:'ɑ',AE:'æ',AH:'ʌ',AO:'ɔ',AW:'aʊ',AY:'aɪ',EH:'ɛ',ER:'ɝ',
  EY:'eɪ',IH:'ɪ',IY:'i',OW:'oʊ',OY:'ɔɪ',UH:'ʊ',UW:'u'
};
const weak={AH:'ə',ER:'ɚ'};
export function pronunciationRecord(raw){
  if(typeof raw!=='string'||!raw||raw.length>200)return null;
  const parts=[],primary=[],secondary=[];
  let count=0;
  for(const code of raw.split(' ')){
    if(Object.hasOwn(consonants,code)){
      parts.push({text:consonants[code]});
      continue;
    }
    const base=code.slice(0,-1),stress=code.slice(-1);
    if(!Object.hasOwn(vowels,base)||!['0','1','2'].includes(stress))return null;
    count++;
    if(stress==='1')primary.push(count);
    if(stress==='2')secondary.push(count);
    const text=stress==='0'&&Object.hasOwn(weak,base)?weak[base]:vowels[base];
    parts.push({text,stress});
  }
  if(!count)return null;
  return {parts,count,primary,secondary};
}

export function pronunciationKey(term){
  if(typeof term!=='string'||term.length>120)return '';
  const key=term.trim().replace(/[’‘]/g,"'").replace(/[‐‑]/g,'-').toLowerCase();
  // 变形和短语不能借用词根的读音，例如 studied 不能直接读成 study。
  return /^[a-z]+(?:[-'][a-z]+)*$/.test(key)?key:'';
}

function lineFor(doc,record,index){
  const {parts,count,primary,secondary}=record;
  const line=doc.createElement('span'),notation=doc.createElement('span'),info=doc.createElement('span');
  line.className='phon-line';
  notation.className='phon-ipa';
  notation.lang='en-US';
  notation.append('/');
  for(const part of parts){
    if(part.stress==='1'||part.stress==='2'){
      const mark=doc.createElement('span');
      mark.className=part.stress==='1'?'phon-primary':'phon-secondary';
      mark.textContent=part.text;
      notation.append(mark);
    }else notation.append(part.text);
  }
  notation.append('/');
  info.className='phon-stress';
  const labels=[count+' 音节'];
  if(primary.length&&count>1)labels.push('第 '+primary.join('、')+' 音节重读');
  if(!primary.length&&!secondary.length)labels.push('弱读');
  if(secondary.length)labels.push('第 '+secondary.join('、')+' 音节次重读');
  info.textContent=labels.join(' · ');
  if(index===0){
    const locale=doc.createElement('span');
    locale.className='phon-region';
    locale.textContent='美式';
    line.append(locale);
  }
  line.append(notation,info);
  return line;
}

export async function mountPronunciation(host,term){
  if(!host)return;
  // 即使用户删除了输入内容，也要让正在途中的上一词结果失效。
  const turn=(turns.get(host)||0)+1;
  turns.set(host,turn);
  host.hidden=true;
  host.replaceChildren();
  const key=pronunciationKey(term);
  if(!key)return;
  let data;
  try{data=await dictionary();}catch{return;}
  if(turns.get(host)!==turn||!Object.hasOwn(data,key))return;
  const rows=data[key];
  if(!Array.isArray(rows)||!rows.length||rows.length>8)return;
  const records=rows.map(pronunciationRecord);
  if(records.some(r=>!r))return;
  host.classList.add('pronunciation');
  host.title='CMUdict 美式音素，实线为主重读元音，点线为次重读元音。'+
    (records.length>1?'列出词典收录的读法，请结合原声和语境辨别。':'');
  host.replaceChildren(...records.map((r,i)=>lineFor(host.ownerDocument,r,i)));
  host.hidden=false;
}
