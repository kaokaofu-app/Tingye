// 专项练习与整卷分开保存。范围校验供答题页、目录和外部备份共用。
export const skillParts=Object.freeze({
  cloze:{name:'选词填空',from:26,to:35},
  match:{name:'长篇匹配',from:36,to:45},
  read1:{name:'仔细阅读一',from:46,to:50},
  read2:{name:'仔细阅读二',from:51,to:55},
  writing:{name:'写作',from:0,to:0},
  translation:{name:'翻译',from:0,to:0}
});
export const skillPrefix='tingye.skill.v1.';
export const skillKey=(id,part)=>skillPrefix+id+'.'+part;
const positive=(n,max=253402300799999,min=0)=>Number.isSafeInteger(n)&&n<=max&&n>=min;
const plain=row=>row!==null&&typeof row==='object'&&!Array.isArray(row);
const paperId=/^cet[46]-\d{4}-(?:0[1-9]|1[0-2])-[123]$/;
export function validSkill(id,part,value){
  if(!paperId.test(id)||!Object.hasOwn(skillParts,part)||!plain(value)||
    Object.keys(value).length!==(Object.hasOwn(value,'revision')?7:6)||!positive(value.round,1000000)||!positive(value.updatedAt)||!value.updatedAt||
    !positive(value.submittedAt)||!plain(value.answers)||typeof value.draft!=='string'||value.draft.length>10000||
    value.draft.includes('\0'))return false;
  const {from,to}=skillParts[part],entries=Object.entries(value.answers);
  if(Object.hasOwn(value,'revision')&&(from||!value.submittedAt||typeof value.revision!=='string'||
      value.revision.length>10000||value.revision.includes('\0')))return false;
  if(!from)return entries.length===0&&value.right===0;
  if(value.draft!==''||!positive(value.right,value.submittedAt?entries.length:0))return false;
  const available=part==='cloze'?/^[A-O]$/:part==='match'?/^[A-Z]$/:/^[A-D]$/;
  if(part==='cloze'&&new Set(Object.values(value.answers)).size!==entries.length)return false;
  return entries.every(([k,v])=>/^\d{2}$/.test(k)&&Number(k)>=from&&Number(k)<=to&&typeof v==='string'&&available.test(v));
}
export function validSkillEntry(key,value){
  const [id,part,...extra]=key.split('.');
  return !extra.length&&validSkill(id,part,value);
}
// 一次只读取用户真的做过的专项，不让目录一进来访问四百多次存储。
export function skillHistory(storage){
  const records=new Map();
  if(!storage)return records;
  for(let i=0;i<storage.length;i++){
    const key=storage.key(i);
    if(!key?.startsWith(skillPrefix))continue;
    const name=key.slice(skillPrefix.length);
    try{
      const data=JSON.parse(storage.getItem(key));
      if(validSkillEntry(name,data))records.set(name,data);
    }catch{/* 损坏数据留给备份入口单独提示，不能导致整个目录打不开。 */}
  }
  return records;
}
