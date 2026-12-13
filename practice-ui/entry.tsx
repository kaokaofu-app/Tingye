import {createRoot} from 'react-dom/client';
import QuizRunner from './components/practice/quiz-runner';
import {loadPaper,preparePaper} from './lib/local-paper';
import {installPracticeLock} from './lib/practice-lock';

const root=createRoot(document.querySelector('main')!);
const id=new URLSearchParams(location.search).get('paper')||'';
// 模考期间首次打开整卷，不预取这套题和已经核对的成绩。
installPracticeLock(start);
function start(){
loadPaper(id).then(desk=>{
  document.title=desk.meta.title+' · '+(desk.paper.level===4?'四级':'六级')+' · 听页';
  // 最近访问只是导航提示；存储空间已满时仍应让学生看到卷面。
  const position=desk.attempt.readPosition();
  const part=position==='part-translation'?'translation':position.startsWith('q')?
    Number(position.slice(1))<26?'listening':'reading':'writing';
  try{localStorage.setItem('tingye.paper.last',id+'/'+part);}catch{}
  let phase = 0;
  function render(view:typeof desk) {
    root.render(<QuizRunner key={phase} desk={view} focusOnOpen={phase>0} onCommit={showSavedPhase}/>);
  }
  function showSavedPhase() {
    // 题面和录音已经到达本页。交卷、重做只需重新读取同一卷的本地作答快照。
    // 上次录音载入失败时仍可由用户主动重试，避免断网交卷后丢掉已经载入的试卷。
    phase++;
    // 在旧题目卸载之前先将焦点交给不会被替换的 main，避免键盘焦点短暂掉回 body。
    document.querySelector('main')?.focus({preventScroll:true});
    render(preparePaper(desk.paper,desk.recording));
  }
  render(desk);
}).catch(error=>root.render(<section className="paper-load-error" role="alert">
  <h1>试卷暂时打不开</h1><p>{error.message}。保存在此浏览器的作答不会因加载失败而丢失。</p>
  <button type="button" onClick={()=>location.reload()}>重新加载</button><a href="/#papers">返回真题目录</a></section>));
}
