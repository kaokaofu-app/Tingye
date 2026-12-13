// 普通作答仍进入整卷页面。只有查看已提交答卷时才加载题面、PDF 阅读器和讲题所需的整卷视图。
import {label,matchesRecording,store,paperAttempt,practiceUrl} from './paper-attempt.js';
import {icon} from './icons.js';
import {readPdf,closeReader,isPaperAsset} from './paper-reader.js';
import {attachReference} from './paper-reference.mjs';
import {materialName,materialRange} from './exam-sections.mjs';
import {readingSource} from './paper-tutor.mjs';
import {writingCount,writingGuide} from './writing-guide.mjs';
import {attachReadingWords} from './reading-words.mjs';
import {studyRoomEnabled, studyRoomUrl, paperContext} from './study-room.js';

import {escapeHtml as esc} from './html.js';
const subjects={writing:'写作',listening:'听力',reading:'阅读',translation:'翻译'};
const chars='ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const url=(id,part)=>'#papers/'+id+(part?'/'+part:'');

const cache=new Map();
async function get(path,signal) {
  const res=await fetch(path,{signal});
  if(!res.ok)throw Error('试卷未能打开');
  return res.json();
}
// 这条路由只展示已经提交的答卷。用静态选项展示原始选择，避免视觉上仍像可编辑的下拉框。
const ordered=options=>Object.entries(options).sort(([a],[b])=>a.localeCompare(b));
function objectiveGrid(numbers,selected,checks) {
  return numbers.map(n=>{
    const choice=selected(n),answer=checks?.[n];
    const check=answer?`<small class="${choice===answer?'right':'wrong'}">${choice===answer?'正确':'应选 '+esc(answer)}</small>`:'';
    return `<div class="paper-answer" data-number="${n}"><button type="button" class="paper-jump" title="查看第 ${n} 题原题"><span>第 ${n} 题</span><strong>${esc(choice)||'未答'}</strong>${check}</button></div>`;
  }).join('');
}
function inlineAnswer(q,selected){
  const entries=ordered(q.options),value=selected(q.n);
  if(q.n>=26&&q.n<46){
    const stem=q.n<36?'第 '+q.n+' 空':q.n+'. '+esc(q.stem.replace(/^\d+\.\s*/,''));
    const text=q.options[value];
    return `<div class="inline-match" id="paper-q-${q.n}" tabindex="-1"><span>${stem}</span><strong>${esc(value)||'未答'}${text&&text!==value?' · '+esc(text):''}</strong></div>`;
  }
  return `<fieldset tabindex="-1" class="read-item" id="paper-q-${q.n}"><legend>${/^第 \d/.test(q.stem)?'':q.n+'. '}${esc(q.stem.replace(/^\d+\.\s*/,''))}</legend>${entries.map(([k,v])=>`<label class="inline-opt"><input disabled type="radio" name="inline-q-${q.n}" value="${esc(k)}" ${k===value?'checked':''}><span class="inline-letter">${esc(k)}</span><span lang="en">${esc(v)}</span></label>`).join('')}</fieldset>`;
}
function webQuestions(blocks,jump,selected) {
  return '<div class="reading-blocks">'+blocks.map((b,i)=>{
    const expanded=jump?b.questions.some(q=>q.n===jump):i===0;
    const bank=b.questions[0].n===26?ordered(b.questions[0].options).map(([k,v])=>{
      const n=b.questions.find(q=>selected(q.n)===k)?.n;
      return `<span data-bank-letter="${esc(k)}" data-used="${Boolean(n)}"><b>${esc(k)}</b> <span lang="en">${esc(v)}</span><small>${n?'第 '+n+' 空':''}</small></span>`;
    }).join(''):'';
    // PDF 提取时产生的硬换行不应打碎手机上的句子。保留段落空行与匹配题段号。
    const paragraphs=b.article?.replace(/\r\n?/g,'\n').replace(/([^\n])\n(?!\n|\[?[A-Z][)\].]\s)/g,'$1 ');
    const article=(b.instructions?'<p class="paper-instructions" lang="en">'+esc(b.instructions)+'</p>':'')+(paragraphs?'<div class="original-text" lang="en">'+esc(paragraphs)+'</div>':'');
    const content=b.questions.map(q=>{
      const material=q.material?.from===q.n?`<h3 class="paper-material">${esc(materialName(q.material))}<small>${esc(materialRange(q.material))}</small></h3>`:'';
      const instructions=q.instructions?'<p class="paper-instructions" lang="en">'+esc(q.instructions)+'</p>':'';
      return material+instructions+inlineAnswer(q,selected);
    }).join('');
    return `<details ${expanded?'open':''}><summary>${esc(b.name)} · 第 ${b.questions[0].n}–${b.questions.at(-1).n} 题</summary>${article}${bank?'<div class="word-pool"><p>每个词限用一次。</p><div class="bank-words">'+bank+'</div></div>':''}${content}</details>`;
  }).join('')+'</div>';
}
export async function showPaperReview({root,id,requested,rawJump,extra,catalog,actions,signal,refresh}) {
  if(signal.aborted)return;
  signal.addEventListener('abort',closeReader,{once:true});
  const {findListening,hasListening,openListening,reviewListening,updateCounts}=actions;
  const query=new URLSearchParams(location.search);
  const part=Object.hasOwn(subjects,requested)?requested:'writing';
  const rawNumber=/^[1-9]\d?$/.test(rawJump)?Number(rawJump):0;
  const jump=!extra.length&&(part==='listening'?rawNumber<=25:part==='reading'&&rawNumber>=26&&rawNumber<=55)?rawNumber:0;
  const anchor=jump?'q'+jump:part==='listening'?'q1':part==='reading'?'q26':requested?'part-'+part:'';
  const action=query.get('paperAction');
  if(query.get('paperId')!==id||!['ai','evidence','reference','revise','lookup','example'].includes(action)){
    location.replace(practiceUrl(id,anchor));
    return;
  }
  if(!cache.has(id)){
    const loaded=await get('/api/papers/'+id,signal);
    if(signal.aborted)return;
    if(loaded?.id!==id)throw Error('试卷不匹配');
    // 多卷对照只保留最近几卷，长时间复习时不让题库常驻内存。
    if(cache.size>=5)cache.delete(cache.keys().next().value);
    cache.set(id,loaded);
  }
  const paper=cache.get(id);
  const session=paperAttempt(paper);
  if(session.invalid) throw Error('这张卷的成绩记录格式异常，已保护原记录。请先在学习记录中导出备份。');
  const {result,phaseRaw,phaseKey}=session;
  // 旧版链接只负责进入考后页面，不允许未交卷时通过链接切换到旧答题流程。
  if(!result){
    location.replace(practiceUrl(id,anchor));
    return;
  }
  // 在其他标签页交卷或重做后，本页也必须切换到同一份答卷。
  window.addEventListener('storage',event=>{
    if(event.key===phaseKey || event.key===null)refresh();
  },{signal});
  document.body.dataset.paperPhase='review';
  const isText=part==='translation'||part==='writing';
  const revisionView=isText&&action==='revise';
  store('tingye.paper.last',id+'/'+part);
  // 模考与答题卡直接复用同一个题组，避免套号或选项顺序不同造成误判。
  let recording=null;
  if(part==='listening'&&paper.listening?.materialPaper){
    // 录音暂时不可用仍可查看考后题面和自己的答案。
    try{recording=await findListening(paper.listening.materialPaper);}catch{}
  }
  if(signal.aborted)return;
  if(!session.current()){refresh();return;}
  const listening=matchesRecording(paper,recording)?recording:null;
  const field=paper[part],choiceFor=n=>result.answers[part]?.[n]||'';
  const guide=part==='writing'?writingGuide(field.prompt):null;
  const numbers=field.blocks?.flatMap(block=>block.questions.map(q=>q.n))||[];
  root.innerHTML=`<div class="paper-library paper-history">
    <div class="paper-actions"><a class="paper-back" href="${esc(practiceUrl(id,jump?'q'+jump:''))}">${icon('left',18)} 返回本卷成绩</a><button type="button" class="outline" data-attempt-action>${icon('repeat',16)} 重新作答</button></div>
    <div class="paper-title"><h1>${label(paper)}</h1></div>
    <nav class="subject-tabs" aria-label="试卷科目">${Object.entries(subjects).map(([k,v])=>`<a href="${url(id,k)}" ${k===part?'aria-current="page"':''}>${v}</a>`).join('')}</nav>
    <div data-result></div>
    <p class="paper-feedback" role="status"></p>
    <div class="paper-work">
      <section class="original-pane"><h2>${subjects[part]}原题${isText?'与参考':''}</h2><div data-original></div></section>
      <section class="work-pane" aria-label="${isText?'我的作答':'答题卡'}"><h2>${isText?'我的作答':'答题卡'}</h2><div data-controls></div></section>
    </div>
  </div>`;
  const original=root.querySelector('[data-original]'),controls=root.querySelector('[data-controls]'),feedback=root.querySelector('.paper-feedback');
  const header=document.querySelector('.mast'),historyPage=root.querySelector('.paper-history');
  // 同一套页面在桌面为左侧导航，在窄屏为顶部一至两行导航，不能用固定高度遮住切换按钮。
  if(header){
    const measure=()=>historyPage.style.setProperty('--history-top',
      (getComputedStyle(header).position==='sticky'?header.offsetHeight:0)+'px');
    measure();
    if(typeof ResizeObserver!=='undefined'){
      const observer=new ResizeObserver(measure);
      observer.observe(header);
      signal.addEventListener('abort',()=>observer.disconnect(),{once:true});
    }
  }
  let evidenceRequest=0;
  async function playEvidence(number){
    if(!listening||!numbers.includes(number)||signal.aborted)return;
    const request=++evidenceRequest;
    const matches=()=>request===evidenceRequest&&!signal.aborted;
    // 同一录音可以对应不同印本。手动点回听和自动跳转都要传原卷 ID 和本轮成绩版本。
    try{
      const clip=await get('/api/papers/'+id+'/evidence/'+number,signal);
      if(!matches())return;
      if(!session.current()){refresh();return;}
      if(clip.paperId!==id||clip.number!==number||clip.lessonId!==listening.id||
        clip.questionIndex!==number-1||clip.audio!==listening.audio.src||!clip.evidence?.length){
        feedback.textContent='这道题的原声尚未核实。';return;
      }
      feedback.textContent='';
      original.querySelector('audio')?.pause();
      const choices=numbers.map(i=>chars.indexOf(choiceFor(i)||' '));
      await reviewListening(listening,number,choices,id,phaseRaw,label(paper));
    }catch{
      if(matches())feedback.textContent='暂时没能打开原声，请重试。';
    }
  }
  function askRevision(value){
    if(signal.aborted||!session.current()||!value.trim())return;
    // 此处只打开讲题面板。修订稿需本人勾选后才随问题发送。
    const detail={kind:'paper',part,id:paper.id,title:label(paper)+' · '+subjects[part]+'修订稿',selected:'',
      draft:value,hasReference:Boolean(field.referenceText)};
    document.dispatchEvent(new CustomEvent('paper-tutor',{detail}));
  }
  function tutorButton() {
    const b=document.createElement('button');
    b.type='button'; b.className='paper-inline'; b.dataset.paperAi=part;
    b.textContent=part==='reading'?'问 AI 这道题':'问 AI '+subjects[part];
    b.onclick=()=>{
      if(signal.aborted)return;
      if(!session.current()){refresh();return;}
      const n=part==='reading'?Number(root.querySelector('[data-tutor-number]')?.value):undefined;
      if(part==='reading'&&!numbers.includes(n)){feedback.textContent='请选择要讲解的阅读题。';return;}
      const selected=part==='reading'?choiceFor(n):'';
      const reading=part==='reading'?readingSource(paper,n,selected):null;
      if(part==='reading'&&!reading){feedback.textContent='这道题尚未收齐可核对的原文和答案。';return;}
      const detail={kind:'paper',part,id:paper.id,title:label(paper)+' · '+subjects[part],number:n,selected,
        reading,draft:isText?result.drafts[part]:'',hasReference:Boolean(field.referenceText)};
      document.dispatchEvent(new CustomEvent('paper-tutor',{detail}));
    };
    return b;
  }
  const work=root.querySelector('.paper-work');
  work.insertAdjacentHTML('beforebegin','<div class="paper-view-switch" aria-label="试卷视图"><button type="button" data-pane="original">看原题</button><button type="button" data-pane="work">'+(isText?'我的作答':'答题卡')+'</button></div>');
  const setPane=which=>{
    work.dataset.pane=which;
    for(const btn of root.querySelectorAll('button[data-pane]'))btn.setAttribute('aria-pressed',String(btn.dataset.pane===which));
  };
  setPane(revisionView?'work':'original');
  for(const btn of root.querySelectorAll('button[data-pane]'))btn.onclick=()=>setPane(btn.dataset.pane);
  // 部分印刷卷把答案速查与翻译题排在同一页，整份 PDF 只放到交卷后。
  const pdfLink='<details class="ref-details" data-print><summary>对照印刷原卷</summary><div data-fullpdf></div></details>';
  if(part==='listening'){
    const audio= listening?.audio;
    const noAudio=paper.listening.materialPaper?
      '<p>配套录音暂时无法打开。<button type="button" class="paper-inline" data-retry-audio>重试录音</button></p>':
      '<p>本套听力尚未核实对应录音，可以选择同考期有原声的试卷。</p>';
    original.innerHTML=(audio?`<div class="original-sound"><audio controls preload="metadata" aria-label="本套听力原声" src="${esc(audio.src)}"></audio><button type="button" class="paper-inline" data-retry-source hidden>重试原声</button>${listening.exam?.shortenedPauses?'<small>此录音缩短了题间停顿</small>':''}</div>`:noAudio)+(field.blocks?.length?webQuestions(field.blocks,jump,choiceFor):'');
    const player=original.querySelector('audio');
    if(player){
      const off=actions.volume.bind(player,true);
      signal.addEventListener('abort',off,{once:true});
      const retry=original.querySelector('[data-retry-source]');
      const failed=()=>{retry.hidden=false;};
      player.addEventListener('error',failed,{signal});
      player.addEventListener('loadedmetadata',()=>{retry.hidden=true;},{signal});
      retry.onclick=()=>player.load();
      if(player.error)failed();
      signal.addEventListener('abort',()=>player.pause(),{once:true});
    }
    original.querySelector('[data-retry-audio]')?.addEventListener('click',refresh);
    if(listening){const btn=document.createElement('button');btn.className='outline';btn.textContent='进入听力模考';btn.onclick=()=>openListening(listening.id);original.prepend(btn);}
    else for(const p of catalog.filter(p=>p.id!==id&&p.level===paper.level&&p.year===paper.year&&p.month===paper.month&&hasListening(p.id))){const link=document.createElement('a');link.className='paper-link';link.href=url(p.id,'listening');link.textContent='练同考期第'+['','一','二','三'][p.set]+'套听力';original.prepend(link);}
  }else if(part==='reading'&&field.blocks?.length){
    original.innerHTML=webQuestions(field.blocks,jump,choiceFor);
    attachReadingWords({root:original,paper,title:label(paper),signal,start:action==='lookup',
      open:(term,context,title)=>{
        if(session.current()&&!signal.aborted)actions.wordLookup(term,context,title,()=>session.current()&&!signal.aborted);
      }});
  }else if(isText&&field.prompt){
    original.innerHTML=`<div class="original-text" lang="${part==='writing'?'en':'zh-CN'}">${esc(field.prompt)}</div>`;
    if(field.correction&&result.drafts[part])original.insertAdjacentHTML('beforeend','<p class="paper-instructions">'+esc(field.correction)+'</p>');
  }else{original.innerHTML='<div data-page></div>';}
  const canvasHost=original.querySelector('[data-page]');
  if(!canvasHost)original.insertAdjacentHTML('afterbegin',pdfLink);
  attachReference({root:original,part,field,paper,signal,open:action==='example'});
  if(canvasHost){
    readPdf(canvasHost,field.alternate||paper.pdf,field.page||1);
  }
  let hasPendingRevision;
  if(isText){
    controls.innerHTML='<textarea class="written-answer" readonly placeholder="本次未作答" aria-label="我的英文作答" spellcheck="false" lang="en"></textarea><small data-wordcount></small>';
    const input=controls.querySelector('textarea');
    input.value=result.drafts[part];
    work.classList.add('paper-writing');
    const editor=await import('./writing-revision.js').catch(()=>null);
    if(signal.aborted)return;
    if(editor)hasPendingRevision=editor.writingRevision({
      controls,part,session,title:label(paper)+' · '+subjects[part],signal,guide,
      onAsk:field.prompt?askRevision:null,open:revisionView
    });
    else feedback.textContent='修订工具没有载入。已保留交卷原稿，请联网后刷新。';
    controls.querySelector('[data-wordcount]').textContent=writingCount(input.value,guide);
  }else{
    controls.innerHTML=numbers.length?'<div class="paper-grid">'+objectiveGrid(numbers,choiceFor,field.keys)+'</div>':'<p>本部分不计入客观题成绩。</p>';
    for(const item of controls.querySelectorAll('[data-number]')){
      const number=Number(item.dataset.number);
      item.querySelector('.paper-jump').onclick=()=>{
        const target=original.querySelector('#paper-q-'+number);
        if(!target)return;
        setPane('original');
        target.closest('details').open=true;
        original.querySelector('[data-located]')?.removeAttribute('data-located');
        target.dataset.located='';
        target.focus({preventScroll:true});
        target.scrollIntoView({block:'center'});
      };
      if(!listening)continue;
      const btn=document.createElement('button');
      btn.type='button';btn.className='paper-inline';btn.textContent='回听依据';
      btn.setAttribute('aria-label','回听依据 · 第 '+number+' 题');
      btn.onclick=()=>playEvidence(number);
      item.append(btn);
    }
    const target=jump&&controls.querySelector(`[data-number="${jump}"]`);
    if(target&&action!=='lookup'){
      setPane('work');
      requestAnimationFrame(()=>{if(!signal.aborted&&!document.querySelector('dialog[open]'))target.querySelector('.paper-jump').focus();});
    }
  }
  const review=root.querySelector('[data-result]');
  const {right,wrong,blank}=result;
  const summary=isText
    ? '交卷原稿 · '+writingCount(result.drafts[part],guide)
    : '共 '+(right+wrong+blank)+' 题 · 答对 '+right+' · 答错 '+wrong+' · 未答 '+blank;
  review.innerHTML=`<section class="paper-review"><h2 tabindex="-1">考后复盘</h2><p>${esc(summary)}</p><details class="ref-details"><summary>查看${subjects[part]}解析</summary><div data-reference></div></details></section>`;
  const ref=review.querySelector('[data-reference]');
  const answerLink=isPaperAsset(paper.answersUrl)?`<a class="paper-link" href="${esc(paper.answersUrl)}" target="_blank" rel="noopener">打开配套参考答案 ${icon('link',16)}</a>`:'';
  ref.innerHTML=(field.referenceText?`<p class="original-text">${esc(field.referenceText)}</p>`:'')+answerLink;
  if(!ref.innerHTML)ref.textContent='本套暂时没有配套参考答案。';
  if(isText&&field.prompt)ref.append(tutorButton());
  if(part==='reading'&&field.blocks?.length){
    const ask=document.createElement('div');ask.className='word-actions';
    ask.innerHTML='<select data-tutor-number aria-label="选择要讲解的阅读题">'+numbers.map(n=>'<option value="'+n+'">第 '+n+' 题</option>').join('')+'</select>';
    ask.firstElementChild.value=String(numbers.find(n=>choiceFor(n)!==field.keys?.[n])??numbers[0]);
    ask.append(tutorButton());ref.append(ask);
  }
  if (studyRoomEnabled && ref.querySelector('[data-paper-ai]')) {
    const link=document.createElement('a');
    link.className='paper-link';
    link.textContent='带到研习室';
    // 从研习室回到当前题时沿用原有弹窗校验，不重新加载原卷，也不自动发出请求。
    link.dataset.studyPart=part;
    link.addEventListener('tingye:coach',()=>{
      if(link.isConnected)ref.querySelector('[data-paper-ai]')?.click();
    },{signal});
    const selector=ref.querySelector('[data-tutor-number]');
    const syncStudyLink=()=>{
      const n=selector ? Number(selector.value) : undefined;
      link.href=studyRoomUrl(paperContext(paper,label(paper),part,n,n?choiceFor(n):'',isText?result.drafts[part]:''));
    };
    syncStudyLink();selector?.addEventListener('change',syncStudyLink);
    ref.querySelector('[data-paper-ai]').after(link);
  }
  const submit=root.querySelector('[data-attempt-action]');
  submit.onclick=()=>{
    if(!session.current()){refresh();return;}
    if(hasPendingRevision?.()){
      feedback.textContent='还有修订没有保存。先保存修订或撤销未保存的修改，再重做。';
      setPane('work');
      controls.querySelector('[data-version=edit]')?.click();
      controls.querySelector('[data-revision]')?.focus();
      return;
    }
    const dialog=document.createElement('dialog');
    dialog.className='paper-confirm';dialog.setAttribute('aria-labelledby','paper-confirm-title');
    dialog.innerHTML=`<form method="dialog" class="dialog-inner"><h2 id="paper-confirm-title">重新做这套题？</h2><p class="dialog-copy">将开始一份空白答卷，保留本次成绩摘要与错题记录。</p><div class="dialog-actions"><button class="outline" value="cancel" autofocus>保留本次答卷</button><button class="primary" value="confirm">开始重做</button></div></form>`;
    root.append(dialog);dialog.showModal();
    dialog.addEventListener('close',async()=>{
      dialog.remove();
      if(dialog.returnValue!=='confirm'||signal.aborted)return;
      const saved=await session.exclusive(()=>!signal.aborted&&session.redo());
      if(signal.aborted)return;
      if(!saved){
        if(!session.current()){refresh();return;}
        feedback.textContent='浏览器未能保存本次操作，请检查浏览器存储后重试。';
        feedback.tabIndex=-1;
        feedback.focus();
        return;
      }
      updateCounts();
      location.assign(practiceUrl(id));
    },{once:true});
  };

  // 一次性动作消费后切回只读地址。刷新、浏览器后退或切换科目时不应再次唤起 AI。
  if(action!=='reference'){
    const here=new URL(location.href);
    here.searchParams.set('paperAction','reference');
    here.searchParams.delete('reviewQuestion');
    history.replaceState(history.state,'',here);
  }
  if(action==='evidence'&&part==='listening'&&jump)await playEvidence(jump);
  if(action==='ai'&&((isText&&requested===part&&rawJump===undefined)||(part==='reading'&&jump))){
    const box=review.querySelector('details');if(box)box.open=true;
    const selector=review.querySelector('[data-tutor-number]');
    if(selector){
      if(!numbers.includes(jump))return;
      selector.value=String(jump);
      selector.dispatchEvent(new Event('change'));
    }
    review.querySelector('[data-paper-ai]')?.click();
  }
}
