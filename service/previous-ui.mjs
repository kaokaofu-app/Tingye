// 学生可能在整卷中停留两小时。发布时只为紧邻的上一个界面保留指纹资源，不回退页面、题库或接口。
import {existsSync,lstatSync,readFileSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {existingFileUnder} from './library.mjs';
import {RequestError} from './tutor.mjs';

const named=/^\/ty-[\w-]+-(?:[A-Z0-9]{8}|[a-f0-9]{16})\.js$/;
const versioned=/^\/(?:(?:theme|app|embedded-room|practice\/desk)\.js|(?:ty-[\w-]+|workspace|listening-session|listening-drills|word-import|writing-check|local-listening|local-reader)\.css|icon\.svg|art\/(?:controls\.svg|reading\.woff)|vendor\/(?:pdfjs\/pdf(?:\.worker)?\.min\.mjs|harper\.wasm\.gz|(?:exam-glosses|pronunciation)-v1\.json|(?:fsrs-6\.0\.1|minisearch|diff|marked|wavesurfer|anki-worker|papaparse|harper-worker|captions|pitchy)\.mjs))$/;
const scope=['format','edition','studyRoom','studyOrigin','openLessons'];
const cap=24*1024*1024;
function localFile(base,name,maximum){
  let file=base;
  for(const part of name.split('/')){
    file=path.join(file,part);
    if(lstatSync(file).isSymbolicLink())throw Error('非普通文件');
  }
  const stat=lstatSync(file);
  if(!stat.isFile()||stat.size>maximum)throw Error('资源长度错误');
  return {data:readFileSync(file),stat};
}
function loadIndex(root,current){
  const folder=path.join(root,'service','previous-ui');
  if(!current||!existsSync(path.join(folder,'index.json')))return new Map();
  try{
    const index=localFile(root,'service/previous-ui/index.json',128*1024);
    const saved=JSON.parse(index.data.toString('utf8'));
    if(!['open','cet'].includes(current.edition)||!scope.every(key=>Object.hasOwn(current,key)&&saved[key]===current[key]))return new Map();
    const rows=Object.entries(saved.files), result=new Map();
    if(rows.length>256)throw Error('文件数超限');
    let left=cap;
    for(const [key,row] of rows){
      if(!key.startsWith('public/'))throw Error('路径错误');
      const name=key.slice(6);
      if(!named.test(name)&&!versioned.test(name))throw Error('非界面资源');
      if(!Array.isArray(row)||row.length!==2||!Number.isSafeInteger(row[0])||row[0]<1||
         row[0]>left||!/^[a-f0-9]{64}$/.test(row[1]))throw Error('索引不完整');
      if(named.test(name)&&Object.hasOwn(current.files,key))continue;
      left-=row[0];
      const {data,stat}=localFile(folder,key,row[0]);
      if(data.length!==row[0]||createHash('sha256').update(data).digest('hex')!==row[1])throw Error('摘要错误');
      const url=named.test(name)?name:name+'?v='+row[1].slice(0,16);
      result.set(url,{key,digest:row[1],version:[stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':')});
    }
    return result;
  }catch{
    // 旧包只是兼容措施。损坏时拒绝旧请求，当前版练习依然要能立即启动。
    console.warn('听页上一版界面未通过完整性核对，已停用旧版资源。');
    return new Map();
  }
}
export function previousUI(root,current){
  if(!current)return ()=>null;
  const index=loadIndex(root,current);
  const expired=()=>new RequestError(410,'这个界面版本已过期，请保存进度后重新载入。');
  async function resolve(row){
    const asset=await existingFileUnder(root,['service','previous-ui',...row.key.split('/')]);
    if(!asset||asset.version!==row.version)throw expired();
    return {asset,digest:row.digest};
  }
  return (name,url)=>{
    const active=current.files['public'+name]?.[1];
    if(named.test(name)){
      if(active)return null;
    }else if(versioned.test(name)){
      const expected=new URLSearchParams(url.slice(url.indexOf('?')+1)).get('v');
      if(!expected||!/^[a-f0-9]{16}$/.test(expected)||active?.slice(0,16)===expected)return null;
    }else return null;
    // 完整地址必须精确匹配，不能用猜测的指纹请求当前的其他文件。
    const row=index.get(url);
    if(!row)throw expired();
    return resolve(row);
  };
}
