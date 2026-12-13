// 使用项目自己的同源静态 Worker。避免主界面阻塞，也无需动态创建 blob 脚本。
import {createBinaryModuleFromUrl,LocalLinter,SuggestionKind} from 'harper.js';

const maxResults=64;
let checker;
function issue(lint,text){
  const span=lint.span();
  try{
    const {start,end}=span,original=lint.get_problem_text();
    // 3.2.0 的 JS 绑定已将 Rust 字符位置转换为 UTF-16。再按原文检查一次，
    // 这样混有表情、汉字和重音字符时，位置不一致的建议也不会错改邻词。
    if(!Number.isInteger(start)||!Number.isInteger(end)||start<0||end<=start||
      end>text.length||text.slice(start,end)!==original)return;
    const kind=lint.lint_kind();
    // 中文段落、网址与邮箱经常被误判为拼写错误。检查英语，不猜学生的中文意思。
    if(/\p{Script=Han}/u.test(original))return;
    const options=lint.suggestions(),fixes=[];
    try{
      for(const item of options){
        let fix;
        switch(item.kind()){
          case SuggestionKind.Remove: fix='';break;
          case SuggestionKind.Replace: fix=item.get_replacement_text();break;
          case SuggestionKind.InsertAfter: fix=original+item.get_replacement_text();break;
          default:continue;
        }
        if(fix!==original&&fix.length<=140&&!/[\r\n\0]/.test(fix)&&!fixes.includes(fix))fixes.push(fix);
        if(fixes.length===3)break;
      }
    }finally{for(const item of options)item.free();}
    return {kind,start,end,original,fixes,message:lint.message().slice(0,450)};
  }finally{span.free();}
}

export async function checkWriting(text,path){
  if(typeof text!=='string'||text.length>24000||!/[a-z]/i.test(text))throw new Error('正文无效');
  const location=globalThis.location;
  const url=new URL(path,location.origin);
  if(url.origin!==location.origin||url.pathname!=='/vendor/harper.wasm'||url.username||url.password||
    url.hash||!/^(\?v=[a-z0-9_-]+)?$/i.test(url.search))throw new Error('资源地址无效');
  if(!checker){
    // slim 去掉了排版和同义词支持。纯文本拼写、语法检查仅需要这一个二进制文件。
    const binary=createBinaryModuleFromUrl(url.href,'slim');
    await binary.setup();
    checker=new LocalLinter({binary});
  }
  const findings=await checker.lint(text,{language:'plaintext',dedup:true,
    regex_mask:String.raw`https?://\S+|[\w.+-]+@[\w.-]+\.\w+`});
  try{
    const items=[];
    for(const lint of findings){
      const item=issue(lint,text);
      if(item)items.push(item);
    }
    items.sort((a,b)=>a.start-b.start||a.end-b.end);
    return {items:items.slice(0,maxResults),more:items.length>maxResults};
  }finally{
    // 及早归还 Wasm 中的诊断对象，避免多次校对同一长文时逐次累积。
    for(const lint of findings)lint.free();
  }
}

if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope){
  self.onmessage=async ({data})=>{
    try{self.postMessage(await checkWriting(data.text,data.path));}
    catch{
      // 跨线程只传失败状态，不输出可能含有原稿片段的底层异常。
      self.postMessage({failed:true});
    }
  };
}
