// 采用 Anki 兼容包的 collection.anki2 + media 结构。表结构参照 MIT 许可的
// genanki，具体来源在同目录的 sources-lock.json，构建时一起输出许可原文。
import initSqlJs from 'sql.js';
import {zipSync,strToU8} from 'fflate';

const schema=[
  'CREATE TABLE col (id integer primary key, crt integer not null, mod integer not null, scm integer not null, ver integer not null, dty integer not null, usn integer not null, ls integer not null, conf text not null, models text not null, decks text not null, dconf text not null, tags text not null)',
  'CREATE TABLE notes (id integer primary key, guid text not null, mid integer not null, mod integer not null, usn integer not null, tags text not null, flds text not null, sfld integer not null, csum integer not null, flags integer not null, data text not null)',
  'CREATE TABLE cards (id integer primary key, nid integer not null, did integer not null, ord integer not null, mod integer not null, usn integer not null, type integer not null, queue integer not null, due integer not null, ivl integer not null, factor integer not null, reps integer not null, lapses integer not null, left integer not null, odue integer not null, odid integer not null, flags integer not null, data text not null)',
  'CREATE TABLE graves (usn integer not null, oid integer not null, type integer not null)',
  'CREATE TABLE revlog (id integer primary key, cid integer not null, usn integer not null, ease integer not null, ivl integer not null, lastIvl integer not null, factor integer not null, time integer not null, type integer not null)',
  'CREATE INDEX ix_cards_sched ON cards (did,queue,due)',
  'CREATE INDEX ix_cards_usn ON cards (usn)',
  'CREATE INDEX ix_cards_nid ON cards (nid)',
  'CREATE INDEX ix_notes_usn ON notes (usn)',
  'CREATE INDEX ix_notes_csum ON notes (csum)',
  'CREATE INDEX ix_revlog_cid ON revlog (cid)',
  'CREATE INDEX ix_revlog_usn ON revlog (usn)'
].join(';');
const deckId=1760395029701,modelId=1760395029702;
function metadata(db,now,count){
  const mod=Math.floor(now/1000);
  const deck=(id,name)=>({
    id,name,mod,usn:-1,collapsed:false,browserCollapsed:false,conf:1,desc:'',dyn:0,
    extendNew:10,extendRev:50,lrnToday:[0,0],newToday:[0,0],revToday:[0,0],timeToday:[0,0]
  });
  const decks={1:deck(1,'Default'),[deckId]:deck(deckId,'听页 · 生词')};
  const dconf={1:{
    id:1,name:'Default',mod:0,usn:0,dyn:false,autoplay:true,maxTaken:60,replayq:true,timer:0,
    new:{bury:true,delays:[1,10],initialFactor:2500,ints:[1,4,7],order:1,perDay:20,separate:true},
    lapse:{delays:[10],leechAction:0,leechFails:8,minInt:1,mult:0},
    rev:{bury:true,ease4:1.3,fuzz:.05,ivlFct:1,maxIvl:36500,minSpace:1,perDay:100}
  }};
  const conf={
    activeDecks:[deckId],curDeck:deckId,curModel:String(modelId),nextPos:count+1,addToCur:true,
    collapseTime:1200,dueCounts:true,estTimes:true,newBury:true,newSpread:0,sortBackwards:false,
    sortType:'noteFld',timeLim:0
  };
  const model={
    id:modelId,name:'听页 · 词义与出处',did:deckId,usn:-1,mod,type:0,sortf:0,tags:[],vers:[],
    latexPre:'',latexPost:'',latexsvg:false,req:[[0,'any',[0]]],
    flds:['Word','Meaning','Source'].map((name,ord)=>({
      name,ord,font:'Arial',rtl:false,size:20,media:[],sticky:false
    })),
    tmpls:[{
      name:'回想释义',ord:0,did:null,bafmt:'',bqfmt:'',bfont:'',bsize:0,
      qfmt:'<div class="term" lang="en">{{Word}}</div>',
      afmt:'{{FrontSide}}<hr id="answer"><div lang="zh">{{Meaning}}</div>'+
        '{{#Source}}<div class="source" lang="zh">{{Source}}</div>{{/Source}}'
    }],
    css:'.card{font:20px/1.6 system-ui,sans-serif;text-align:center;overflow-wrap:anywhere;padding:6vh 5vw}'+
      '.term{font:600 1.55em/1.3 Georgia,serif}.source{margin-top:1.6em;font-size:.74em;opacity:.78}'+
      'hr{width:3em;border:0;border-top:1px solid currentColor;opacity:.3;margin:1.2em auto}'
  };
  db.run("INSERT INTO col VALUES (1,?,?,?,11,0,0,0,?,?,?,?,'{}')",[
    mod,now,now,...[conf,{[modelId]:model},decks,dconf].map(value=>JSON.stringify(value))
  ]);
}

const encode=new TextEncoder();
async function identity(term){
  // 用户改释义、改大小写或调整筛选顺序后，Anki 仍可按同一条笔记匹配。
  // 首字段的 SHA-1 前 32 位是 Anki 内部查重约定。GUID 另取带命名空间的 SHA-256。
  const [key,checksum]=await Promise.all([
    crypto.subtle.digest('SHA-256',encode.encode('tingye:word:v1:'+term.toLocaleLowerCase('en'))),
    crypto.subtle.digest('SHA-1',encode.encode(term))
  ]);
  const guid=btoa(String.fromCharCode(...new Uint8Array(key,0,12))).replaceAll('+','-').replaceAll('/','_');
  return [guid,new DataView(checksum).getUint32(0)];
}

async function makeArchive(rows){
  const SQL=await initSqlJs();
  const db=new SQL.Database();
  try{
    const now=Date.now(),mod=Math.floor(now/1000);
    db.run(schema);
    db.run('BEGIN');
    metadata(db,now,rows.length);
    const note=db.prepare("INSERT INTO notes VALUES (?,?,?,?,-1,' 听页 ',?,?,?,0,'')");
    const card=db.prepare("INSERT INTO cards VALUES (?,?,?,0,?,-1,0,0,?,0,0,0,0,0,0,0,0,'')");
    try{
      // 分批计算标识，避免大词本一次创建成千上万个加密任务。
      for(let start=0;start<rows.length;start+=64){
        const chunk=rows.slice(start,start+64);
        const ids=await Promise.all(chunk.map(row=>identity(row.term)));
        for(const [i,row] of chunk.entries()){
          const [guid,checksum]=ids[i],order=start+i+1,id=now-rows.length+order;
          note.run([id,guid,modelId,mod,row.fields.join('\x1f'),row.term,checksum]);
          card.run([id,id,deckId,mod,order]);
        }
      }
    }finally{note.free();card.free();}
    db.run('COMMIT');
    return zipSync({'collection.anki2':db.export(),media:strToU8('{}')},{level:5});
  }finally{db.close();}
}

self.onmessage=async({data})=>{
  try{
    const bytes=await makeArchive(data);
    self.postMessage(bytes,[bytes.buffer]);
  }catch{
    // 不在控制台或错误提示里包含词条、SQL 或整段异常对象。
    self.postMessage(null);
  }finally{self.close();}
};
