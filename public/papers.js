import {memory} from './paper-attempt.js';
import {renderPaperDirectory} from './paper-directory.js';
import {listPapers} from './catalog.mjs';
import {escapeHtml as esc} from './html.js';
export function paperMistakes(){
  try {
    const rows=[];
    for(let i=0;i<localStorage.length;i++){
      const key=localStorage.key(i);
      if(!key?.startsWith('tingye.correction.'))continue;
      // 个别旧记录可能写到一半，仍要展示同一浏览器中其余可读的错题。
      try{
        const row=JSON.parse(memory(key));
        if(!row||!/^cet[46]-\d{4}-\d{2}-[123]$/.test(row.paper)||!Number.isInteger(row.n)||row.n<1||row.n>55)continue;
        if(row.part!==(row.n<=25?'listening':'reading')||key!=='tingye.correction.'+row.paper+'.'+row.part+'.'+row.n)continue;
        if(typeof row.done==='boolean')rows.push(row);
      }catch{}
    }
    return rows;
  }catch{return [];}
}
let paperSession;
export function leavePapers(){
  paperSession?.abort();
  delete document.body.dataset.paperPhase;
}
export async function showPapers(root,hash,actions) {
  leavePapers();
  paperSession=new AbortController();
  const {signal}=paperSession;
  if(hash.split('/')[1]==='mine'){
    // 我的题库与真题目录分开读取。即便真题服务暂时不可用，本机题库仍可独立打开。
    document.title='我的题库 · 听页';
    root.innerHTML='<p role="status">正在打开本机题库…</p>';
    try{
      const {showPersonalPapers}=await import('./personal-papers.js');
      if(!signal.aborted)await showPersonalPapers(root,hash.split('/')[2],signal);
    }catch{
      if(!signal.aborted)root.innerHTML='<div class="empty" role="alert">暂时无法打开题库，请允许本站在本机存储数据后重试。 <a href="#papers">返回真题</a></div>';
    }
    return;
  }
  if(hash.split('/')[1])document.body.dataset.paperPhase='answering';
  root.innerHTML='<p role="status">正在读取真题目录…</p>';
  try{
    const catalog=await listPapers();
    if(signal.aborted)return;
    const [,id,requested,rawJump,...extra]=hash.split('/');
    const row=catalog.find(p=>p.id===id);
    if(!row||row.unavailable){
      delete document.body.dataset.paperPhase;
      renderPaperDirectory(root,catalog,signal,actions.lastListening);
      if(id){
        const message=document.createElement('p');
        message.className='paper-missing-route';message.setAttribute('role','status');
        message.textContent=row?'本卷暂时不可用，请先选择其他套卷。':'没有找到这份试卷，请在目录中重新选择。';
        root.prepend(message);
      }
      return;
    }
    // 跳转或跨标签重做后，下载刚完成的旧视图不能再覆盖当前页面。
    const view=await import('./paper-review.js').catch(()=>null);
    if(signal.aborted)return;
    if(!view){
      root.innerHTML='<div class="empty"><p role="alert">复盘工具没有载入，可能是网络断开或页面刚刚更新。</p><button class="primary" data-act="reload-page" type="button">重新加载页面</button> <a href="#papers">返回目录</a></div>';
      return;
    }
    const refresh=()=>{if(!signal.aborted)showPapers(root,hash,actions);};
    await view.showPaperReview({root,id,requested,rawJump,extra,catalog,actions,signal,refresh});
  }catch(error){
    if(signal.aborted)return;
    const copy=error.message?.startsWith('这张卷')?error.message:'试卷暂时没有载入，请检查网络后重试。';
    root.innerHTML='<div class="empty"><p role="alert">'+esc(copy)+'</p><button class="soft-button" type="button" data-retry>重新加载</button> <a href="#progress">学习记录</a></div>';
    root.querySelector('[data-retry]').onclick=()=>showPapers(root,hash,actions);
  }
}
