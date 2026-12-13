// 普通背词不加载 SQLite。只有用户点了「下载卡包」才启动同源 Worker，
// 筛选结果在打开弹窗时冻结，导出期间别的标签页更新词本不会悄悄改变导出范围。
const workerUrl=typeof __TY_ASSETS__==='undefined'?'/vendor/anki-worker.mjs':__TY_ASSETS__['vendor/anki-worker.mjs'];

function plain(value,max){
  if(typeof value!=='string'||value.length>max)return '';
  // 清除 Anki 的字段分隔符、制表符和换行。保留所有可见字符。
  return value.replace(/[\u0000-\u001f\u007f]+/g,' ').trim().normalize('NFC');
}
function literal(value){
  // 卡片字段由 Anki 作为 HTML 显示。用户原文、[sound:...]、LaTeX 与模板指令
  // 都应是可见的普通文字，不能加载外部媒体或改变卡片结构。
  return value.replace(/[&<>"'[\]{}\\]/g,c=>'&#'+c.charCodeAt(0)+';');
}

export function selectAnkiWords(words){
  const rows=[],seen=new Set();
  let size=0;
  for(const word of words){
    const term=plain(word?.term,240),meaning=plain(word?.meaning,1000);
    const key=term.toLocaleLowerCase('en');
    if(!term||!meaning||seen.has(key))continue;
    seen.add(key);
    const fields=[literal(term),literal(meaning),literal(plain(word.lessonTitle,500))];
    rows.push({term,fields});
    size+=fields[0].length+fields[1].length+fields[2].length;
  }
  // 压缩时数据库与归档在 Worker 内暂时共存，过大时仍可导出轻量文本。
  return {rows,skipped:words.length-rows.length,large:rows.length>10000||size>4_000_000};
}

export function ankiText(rows){
  // 不附加 BOM，以便第一行 #separator 能正常被识别。引用字段使 # 开头的词
  // 不会被读取为配置行。不要固定 #columns 名称：中文版与英文版按本地化字段名
  // 匹配时会误把背面当成标签。省略列名让两字段模板按位置接收正面、背面。
  const lines=[
    '#separator:Tab','#html:true','#notetype:Basic','#deck:听页 · 生词','#tags:听页'
  ];
  for(const {fields:[term,meaning,source]} of rows){
    const back=source?meaning+'<br><br><small>'+source+'</small>':meaning;
    lines.push('"'+term+'"\t"'+back+'"');
  }
  return new Blob([lines.join('\n')+'\n'],{type:'text/plain;charset=utf-8'});
}

export function ankiArchive(rows,signal){
  return new Promise((resolve,reject)=>{
    if(signal.aborted){reject(signal.reason);return;}
    const worker=new Worker(workerUrl,{type:'module',name:'tingye-anki'});
    const stop=()=>finish(null);
    const timer=setTimeout(stop,60000);
    function finish(bytes){
      clearTimeout(timer);
      signal.removeEventListener('abort',stop);
      worker.terminate();
      if(bytes instanceof Uint8Array&&bytes[0]===80&&bytes[1]===75){
        resolve(new Blob([bytes],{type:'application/octet-stream'}));
      }else reject(new Error('卡包生成失败'));
    }
    signal.addEventListener('abort',stop,{once:true});
    worker.onmessage=event=>finish(event.data);
    worker.onerror=event=>{event.preventDefault();stop();};
    worker.onmessageerror=stop;
    try{worker.postMessage(rows);}catch{stop();}
  });
}
