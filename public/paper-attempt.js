import {reviewAfterExam} from './review-schedule.mjs';

const label=p=>`${p.year} 年 ${p.month} 月 · ${p.level===4?'四级':'六级'}第${['','一','二','三'][p.set]}套`;
const wordBlanks=Array.from({length:10},(_,i)=>26+i);
const isWordBlank=n=>wordBlanks.includes(Number(n));
const isObject=value=>value!==null&&typeof value==='object'&&!Array.isArray(value);
const nonnegative=value=>Number.isSafeInteger(value)&&value>=0;
const safeNumber=value=>nonnegative(Number(value))?Number(value):0;
const safeText=value=>typeof value==='string'?value:'';
const phaseName=id=>'tingye.paper.'+id+'.';
const phasePrefix=round=>round?'r'+round+'.':'';
const draftParts=['writing','translation'];
const partOf=no=>no<26?'listening':'reading';
const validNo=no=>Number.isInteger(no)&&no>=1&&no<=55;
function validLetter(no,value){
  if(!validNo(no)||typeof value!=='string')return false;
  return (isWordBlank(no)?/^[A-O]$/:no>=36&&no<=45?/^[A-Z]$/:/^[A-D]$/).test(value);
}
function validPosition(id,total){
  if(draftParts.some(part=>id==='part-'+part))return id;
  if(typeof id!=='string'||!/^q[1-9]\d?$/.test(id))return '';
  const no=Number(id.slice(1));
  return validNo(no)&&(no>25||total>30)?id:'';
}
function parse(value){try{return JSON.parse(value);}catch{return null;}}
function validScore(score){
  return isObject(score)&&['right','wrong','blank'].every(k=>nonnegative(score[k]))&&
    ['elapsedMs','submittedAt'].every(k=>!Object.hasOwn(score,k)||nonnegative(score[k]))&&
    score.right+score.wrong+score.blank>0&&score.right+score.wrong+score.blank<=55;
}
function validAnswers(snapshot){
  if(!isObject(snapshot.answers))return false;
  let count=0;
  for(const part of ['reading','listening']){
    const choices=snapshot.answers[part];
    if(!isObject(choices))return false;
    for(const [field,value] of Object.entries(choices)){
      const n=Number(field);
      if(String(n)!==field||partOf(n)!==part||!validLetter(n,value))return false;
      count++;
    }
  }
  // 旧成绩允许当时出现过的重复选词，但已答题数必须与答对、答错之和一致。
  return count===snapshot.right+snapshot.wrong;
}
function readPhase(raw){
  const state=raw?parse(raw):{round:0};
  const round=nonnegative(state?.round)?state.round:0;
  const snapshot=state?.result;
  const graded=validScore(snapshot)&&validAnswers(snapshot)&&
    isObject(snapshot.drafts)&&draftParts.every(k=>typeof snapshot.drafts[k]==='string');
  const history=Array.isArray(state?.history)?state.history.filter((item,i,list)=>
    validScore(item)&&nonnegative(item.round)&&item.round<round&&(!i||list[i-1]?.round<item.round)&&
    nonnegative(item.elapsedMs)&&nonnegative(item.submittedAt)):[];
  // 不把损坏的成绩当作空白卷直接覆盖。保留原值，让用户仍能从备份中找回。
  const invalid=!isObject(state)||!nonnegative(state.round)||(snapshot!=null&&!graded)||
    (state.history!=null&&(!Array.isArray(state.history)||history.length!==state.history.length));
  return {round,result:graded?snapshot:null,history,invalid};
}

function memory(key) { try{return localStorage.getItem(key)||'';}catch{return '';} }
function store(key,val) {try{localStorage.setItem(key,val);return true;}catch{return false;} }
// 一篇选词填空共用一个词库。旧版按题号存储；只迁移未交的草稿，成绩快照保持原样。
function wordBankDraft(key,get=memory){
  const saved=get(key('word-bank','reading'));
  let previous=null;
  if(saved)try{
    const parsed=JSON.parse(saved);
    if(parsed&&typeof parsed==='object'&&!Array.isArray(parsed))previous=parsed;
  }catch{}
  const answers={},used=new Set(),released=[];
  for(const n of wordBlanks){
    const letter=previous?previous[n]:get(key(n,'reading'));
    if(typeof letter!=='string'||!/^[A-O]$/.test(letter))continue;
    if(used.has(letter)){released.push(n);continue;}
    used.add(letter);
    answers[n]=letter;
  }
  return {answers,released};
}
function capturePaper(paper,selection,draftFor){
  const answers={reading:{},listening:{}};
  let right=0,wrong=0,blank=0;
  for(const section of Object.keys(answers)){
    const keys=paper[section]?.keys||{};
    const start=section==='reading'?26:1,end=section==='reading'?55:25;
    for(let n=start;n<=end;n++){
      if(!keys[n])continue;
      const chosen=selection(section,n);
      const choice=validLetter(n,chosen)?chosen:'';
      if(choice)answers[section][n]=choice;
      if(!choice)blank++;
      else if(choice===keys[n])right++;
      else wrong++;
    }
  }
  return {answers,drafts:{writing:safeText(draftFor('writing')),translation:safeText(draftFor('translation'))},right,wrong,blank};
}
function correctionWrites(paper,result){
  const writes=[];
  for(const section of ['reading','listening']){
    for(const [number,answer] of Object.entries(paper[section]?.keys||{})){
      const n=Number(number),value=result.answers[section][n]||'';
      const storageId='tingye.correction.'+paper.id+'.'+section+'.'+n;
      const prior=localStorage.getItem(storageId);
      if(value===answer&&!prior)continue;
      const previous=parse(prior);
      const row={...(isObject(previous)?previous:{}),paper:paper.id,title:label(paper),part:section,n,
        first:previous?.first??value,done:value===answer};
      // 独立订正记录与整卷共享同一道题。答错要重新安排复习，但不能清掉累计重练次数。
      if(isObject(row.review))row.review=reviewAfterExam(row.review,row.done,value,result.submittedAt||Date.now());
      writes.push([storageId,JSON.stringify(row),prior]);
    }
  }
  return writes;
}
function commitPaper(paper,result,phase){
  const undo=[];
  try{
    // localStorage 没有事务。先记下旧值，把“切到已交卷”的键放最后；
    // 中间写满时恢复本次改动，保留草稿，避免已显示成绩却漏收错题。
    const writes=correctionWrites(paper,result);
    if(phase)writes.push(phase);
    for(const [key,value,before] of writes){
      if(value===before)continue;
      if(localStorage.getItem(key)!==before)throw Error('其他标签页正在修改这份记录');
      localStorage.setItem(key,value);
      undo.push([key,value,before]);
    }
    return true;
  }catch{
    for(const [key,value,before] of undo.reverse())try{
      if(localStorage.getItem(key)!==value)continue;
      if(before===null)localStorage.removeItem(key);
      else localStorage.setItem(key,before);
    }catch{ /* 存储已被浏览器禁用时，交卷照样返回失败并提醒保留作答。 */ }
    return false;
  }
}
function recordCorrections(paper,result){return commitPaper(paper,result,null);}

export {wordBlanks,isWordBlank,label,memory,store,wordBankDraft,capturePaper,recordCorrections};

// 考场与成绩页共同核验题序、选项和共享音频的印本归属，防止两边展示不同版本。
export function matchesRecording(paper,recording){
  const printed=paper.listening?.blocks?.flatMap(block=>block.questions)||[];
  return !!(recording&&paper.listening?.materialPaper&&
    recording.id===paper.listening.materialPaper+'-full'&&
    recording.audio?.src&&Array.isArray(recording.questions)&&recording.questions.length===25&&
    Array.isArray(recording.sentences)&&printed.length===25&&
    recording.questions.every((q,i)=>Array.isArray(q?.options)&&q.options.length===4&&
      Number(q.paperNumber??i+1)===i+1&&printed[i]?.n===i+1&&
      'ABCD'[q.answer]===printed[i].key&&q.options.every((text,j)=>printed[i].options?.['ABCD'[j]]===text)));
}

export function practiceUrl(id,section=''){
  return '/practice/index.html?paper='+encodeURIComponent(id)+(section?'#'+encodeURIComponent(section):'');
}

// 目录和学习记录一次性读取答题相关的键，不逐卷查询上百个空键，也不解析 AI 或单词本内容。
// 不重算历史分数，不写迁移标记，旧版的单题草稿、秒计时和标记继续可读。
export function paperProgress(catalog){
  const ids=new Set(catalog.map(row=>row.id)),indexed=new Map();
  try{
    for(let i=0,len=localStorage.length;i<len;i++){
      const name=localStorage.key(i);
      if(!name?.startsWith('tingye.paper.'))continue;
      const field=name.slice('tingye.paper.'.length),split=field.indexOf('.');
      if(split<1)continue;
      const id=field.slice(0,split);
      if(!ids.has(id))continue;
      if(!indexed.has(id))indexed.set(id,new Map());
      indexed.get(id).set(field.slice(split+1),memory(name));
    }
  }catch{ /* 无痕模式可能禁止访问存储，仍返回题库的真实题量。 */ }
  return new Map(catalog.map(row=>{
    const id=row.id,fields=indexed.get(id);
    const {round,result,invalid}=readPhase(fields?.get('attempt'));
    const prefix=phasePrefix(round),get=name=>fields?.get(prefix+name)||'';
    const total=result?result.right+result.wrong+result.blank:
      row.total===30||row.hasListening===false||row.listening?.materialPaper===null?30:55;
    const legacy=parse(get('exam.session'));
    const writing=!!(result?result.drafts.writing:get('writing.draft')).trim();
    const translation=!!(result?result.drafts.translation:get('translation.draft')).trim();
    const elapsedMs=safeNumber(result?.elapsedMs??(get('exam.elapsed-ms')||Number(legacy?.elapsed||0)*1000));
    const position=validPosition(get('exam.position'),total);
    const submittedAt=safeNumber(result?.submittedAt);
    const updatedAt=submittedAt||safeNumber(get('exam.updated-ms'));
    let answered=0,flagged=0;
    if(fields){
      const words=result?null:wordBankDraft((n,part)=>part+'.'+n,get).answers;
      for(let n=56-total;n<=55;n++){
        const flag=get('exam.flag.'+n);
        if(flag?flag==='1':Array.isArray(legacy?.flagged)&&legacy.flagged.includes(n))flagged++;
        if(!result&&validLetter(n,isWordBlank(n)?words[n]:get(partOf(n)+'.'+n)))answered++;
      }
    }
    if(result)answered=result.right+result.wrong;
    // 只打开过页面或让计时器走了几秒不能算已开始，避免“继续作答”淹没真正写过的试卷。
    const status=result?'submitted':answered||writing||translation||flagged||safeNumber(get('exam.audio-ms'))?'active':'new';
    return [id,{id,round,status,answered,total,right:result?.right||0,wrong:result?.wrong||0,
      blank:total-answered,writing,translation,flagged,position,elapsedMs,updatedAt,submittedAt,invalid}];
  }));
}

export function paperAttempt(paper,allowEdit=()=>true){
  const base=phaseName(paper.id),phaseKey=base+'attempt';
  let phase=null,blocked=false;
  try{phase=localStorage.getItem(phaseKey);}catch{blocked=true;}
  const {round,result,history,invalid}=readPhase(phase);
  const key=(field,section)=>base+phasePrefix(round)+section+'.'+field;
  const keys={...paper.listening?.keys,...paper.reading?.keys};
  const total=Object.keys(keys).length;
  const available=no=>validNo(no)&&!!keys[no];
  const validChoice=(no,letter)=>{
    if(!available(no)||!validLetter(no,letter))return false;
    const options=paper[partOf(no)]?.options?.[no];
    return !options||Object.hasOwn(options,letter);
  };
  const bankKey=key('word-bank','reading');
  const metadataKey=key('session','exam');
  const elapsedKey=key('elapsed-ms','exam');
  const positionKey=key('position','exam');
  const updatedKey=key('updated-ms','exam');
  const audioKey=key('audio-ms','exam');
  const flagPrefix=key('flag.','exam');
  function oldMetadata(){
    try{return JSON.parse(memory(metadataKey))||{};}catch{return {};}
  }
  function readElapsedMs(){
    // 旧版本保存整秒；新版本单独存毫秒，刷新或切标签时不会反复丢掉余数。
    return safeNumber(result?.elapsedMs??(memory(elapsedKey)||Number(oldMetadata().elapsed||0)*1000));
  }
  function readFlags(){
    const legacy=oldMetadata().flagged;
    return Array.from({length:55},(_,i)=>i+1).filter(no=>{
      if(!available(no))return false;
      const override=memory(flagPrefix+no);
      return override?override==='1':Array.isArray(legacy)&&legacy.includes(no);
    });
  }
  function read(){
    const {answers:words,released}=result?{answers:{},released:[]}:wordBankDraft(key);
    /** @type {Record<string,string>} 数字题号在浏览器存储和 DOM 中均为字符串键。 */
    const answers={};
    for(let no=1;no<=55;no++){
      if(!available(no))continue;
      const section=partOf(no);
      const value=result?result.answers?.[section]?.[no]:isWordBlank(no)?words[no]:memory(key(no,section));
      if(validChoice(no,value))answers[no]=value;
    }
    return {answers,released,drafts:Object.fromEntries(draftParts.map(s=>[s,result?result.drafts[s]:memory(key('draft',s))]))};
  }
  const current=()=>{try{return localStorage.getItem(phaseKey)===phase;}catch{return false;}};
  const canCheckpoint=()=>!blocked&&!invalid&&!result&&current();
  const writable=()=>canCheckpoint()&&allowEdit();
  function remember(position){
    if(!validPosition(position,total)||!writable())return false;
    const previous=memory(positionKey);
    if(position!==previous&&!store(positionKey,position))return false;
    const now=Date.now();
    // 长文输入逐字保存正文，目录排序时间只需秒级精度。
    if(position!==previous||now-safeNumber(memory(updatedKey))>=1000)return store(updatedKey,String(now));
    return true;
  }
  function pick(no,letter,expected){
    if(!writable()||!available(no)||(letter!==''&&!validChoice(no,letter)))return false;
    let ok;
    if(isWordBlank(no)){
      const {answers}=wordBankDraft(key);
      if(expected!==undefined&&(answers[no]||'')!==expected)return false;
      if(letter&&Object.entries(answers).some(([n,v])=>Number(n)!==no&&v===letter))return false;
      if(letter)answers[no]=letter;else delete answers[no];
      ok=store(bankKey,JSON.stringify(answers));
    }else{
      const name=key(no,partOf(no)),prior=memory(name);
      if(expected!==undefined&&(validChoice(no,prior)?prior:'')!==expected)return false;
      ok=store(name,letter);
    }
    if(ok)remember('q'+no);
    return ok;
  }
  function draft(section,value,expected){
    if(!writable()||!draftParts.includes(section)||typeof value!=='string')return false;
    const name=key('draft',section);
    if(expected!==undefined&&memory(name)!==expected)return false;
    if(!store(name,value))return false;
    remember('part-'+section);
    return true;
  }
  function finish(elapsed=readElapsedMs()){
    if(!writable()||!total||!nonnegative(elapsed))return false;
    const {answers,drafts}=read();
    const snapshot=capturePaper(paper,(_,no)=>answers[no]||'',s=>drafts[s]);
    Object.assign(snapshot,{submittedAt:Date.now(),elapsedMs:Math.max(elapsed,readElapsedMs())});
    return commitPaper(paper,snapshot,[phaseKey,JSON.stringify({round,result:snapshot,history}),phase]);
  }
  function redo(){
    if(!result||invalid||!current()||!allowEdit()||!nonnegative(round+1))return false;
    const {right,wrong,blank}=result;
    // 只为重做保留上一轮摘要，避免复制长作文和所有答案；老版提交时间未知时不伪造日期。
    const row={round,right,wrong,blank,submittedAt:safeNumber(result.submittedAt),elapsedMs:readElapsedMs()};
    return store(phaseKey,JSON.stringify({round:round+1,history:[...history,row]}));
  }
  async function exclusive(write){
    // 多标签共享一个词库和交卷快照。支持 Web Locks 的浏览器按卷串行化读改写。
    try{return globalThis.navigator?.locks?await navigator.locks.request(phaseKey,()=>write()):await write();}
    catch{return false;}
  }
  return {read,pick,draft,finish,redo,result,round,history,invalid,blocked,current,phaseKey,phaseRaw:phase,base,exclusive,
    metadataKey,elapsedKey,flagPrefix,positionKey,updatedKey,audioKey,readElapsedMs,readFlags,remember,
    readPosition:()=>result?'':validPosition(memory(positionKey),total),
    readAudio:()=>result?0:safeNumber(memory(audioKey)),
    // 模考开始时允许普通练习最后保存一次暂停位置和计时，不允许改变答案或提交试卷。
    saveAudio:ms=>canCheckpoint()&&nonnegative(ms)&&store(audioKey,String(ms)),
    saveElapsed:ms=>canCheckpoint()&&nonnegative(ms)&&store(elapsedKey,String(Math.max(readElapsedMs(),ms))),
    flag:(no,value)=>{
      if(!writable()||!available(no)||typeof value!=='boolean'||!store(flagPrefix+no,value?'1':'0'))return false;
      remember('q'+no);
      return true;
    },
    draftKey:section=>key('draft',section),
  };
}
