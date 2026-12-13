import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {label, paperProgress, practiceUrl, memory} from './paper-attempt.js';
import {paperDetail} from './catalog.mjs';
import {isReviewDue, nextReviewDue} from './review-schedule.mjs';
import {orderedWords, dueWords, dueAt} from './word-review.mjs';
import {downloadFile} from './wordbook.js';
import {skillParts,skillHistory} from './skill-state.mjs';
import {analyzeAttempt,combineAttempts,upcomingWork} from './learning-metrics.mjs';
import {validExam} from './exam-state.mjs';
import {listeningHistory} from './study-units.mjs';
import {formatTime} from './player.js';

const names={lessons:'精听记录',words:'生词',papers:'真题卷',corrections:'整卷订正',results:'模考成绩',drills:'听写记录',markers:'复读区间',skills:'读写专项'};
const countsText=c=>Object.entries(names).filter(([k])=>c[k]).map(([k,n])=>n+' '+c[k]).join('、')||'没有可迁移的记录';
const dateLabel=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric'});
const stamp=t=>Number.isSafeInteger(t)&&t>0&&Number.isFinite(+new Date(t))?dateLabel.format(t):'';
const sum=(rows,key)=>rows.reduce((v,r)=>v+(r[key]||0),0);
const when=t=>stamp(t)?stamp(t)+' · ':'';
const percent=(part,total)=>total?Math.round(part*100/total):0;
function task(id,symbol,title,detail,action) {
  return `<button class="plan-step" type="button" data-plan="${esc(id)}"><span class="plan-icon">${icon(symbol,22)}</span>
    <span><strong>${esc(title)}</strong><small>${esc(detail)}</small></span><span class="plan-go">${action} ${icon('right',16)}</span></button>`;
}
export function learningPlan(rows,words,now=Date.now()) {
  let open=0,again=0,next=Infinity;
  for(const row of rows){
    if(!row.done)open++;
    else if(isReviewDue(row,now))again++;
    else next=Math.min(next,nextReviewDue(row)||Infinity);
  }
  const list=orderedWords(words);
  for(const word of list)if(dueAt(word)>now)next=Math.min(next,dueAt(word));
  return {open,again,words:dueWords(list,now).length,next};
}

// 只采用浏览器中真实交过的试卷，不根据错题数量反推分数，不把写作和翻译算作零分。
export function learningReport(catalog,library,outlines={}) {
  const stats=paperProgress(catalog), submitted=[],active=[],listening=[];
  for(const row of catalog){
    const info=stats.get(row.id);
    if(info.status==='active')active.push({row,info});
    if(info.status==='submitted')submitted.push({row,info});
  }
  const skills=new Map();
  for(const l of library){
    if(!l.exam)continue;
    let result;
    try{result=JSON.parse(memory('tingye.exam.result.v1.'+l.id));}catch{continue;}
    // 成绩链接和模考详情共用校验，防止统计页出现一条点进去却只有开考按钮的坏记录。
    if(result?.status!=='done'||!validExam(result,l))continue;
    let right=0;
    l.questions.forEach((q,i)=>{
      const type=q.material?.kind||'其他听力';
      const group=skills.get(type)||{type,answered:0,correct:0,blank:0};
      if(result.choices[i]===null)group.blank++;
      else{group.answered++;if(result.choices[i]===q.answer){group.correct++;right++;}}
      skills.set(type,group);
    });
    listening.push({l,right,finishedAt:result.finishedAt,total:l.questions.length});
  }
  const byDate=(a,b)=>b.info.updatedAt-a.info.updatedAt;
  const breakdown=combineAttempts(submitted.map(({row})=>{
    try {
      const snapshot=JSON.parse(memory('tingye.paper.'+row.id+'.attempt'));
      return analyzeAttempt(snapshot?.result,outlines[row.id]);
    }catch{return null;}
  }));
  return {active:active.sort(byDate),submitted:submitted.sort(byDate),listening:listening.sort((a,b)=>b.finishedAt-a.finishedAt),skills:[...skills.values()],breakdown};
}
function gradeBars(groups) {
  return `<div class="skill-rows">${groups.map(({type,answered,correct,blank})=>`<div><b>${esc(type)}</b><span>${answered?'答对 '+correct+' / '+answered:'尚未作答'}${blank?' · 漏答 '+blank:''}</span>
    <progress aria-label="${esc(type)}答对题数" value="${correct}" max="${answered||1}"></progress><strong>${answered?percent(correct,answered)+'%':'—'}</strong></div>`).join('')}</div>`;
}
function schedule(rows,words) {
  const days=upcomingWork(rows,words);
  const hasItems=days.some(day=>day.exercises||day.words);
  if(!hasItems)return '';
  return `<details class="learning-schedule"><summary>未来 7 天的复习安排</summary>
    <p>仅列出已安排的下一次复习。完成后会按表现更新。</p>
    <ul>${days.map(({date,exercises,words},i)=>`<li><b>${i===0?'今天':i===1?'明天':stamp(date)}</b><span>${[exercises?exercises+' 题':'',words?words+' 词':''].filter(Boolean).join(' · ')||'—'}</span></li>`).join('')}</ul>
    <div class="calendar-action"><button class="quiet" type="button" data-calendar>${icon('download',16)}导出到日历</button>
      <span role="status">仅含日期、复习数量和学习入口。导入后不会自动同步。</span></div>
  </details>`;
}
function reports(report,rows) {
  const {submitted,listening,skills}=report,links=[];
  for(const {row,info} of submitted)links.push({time:info.submittedAt,html:`<a href="${practiceUrl(row.id)}"><span>${esc(label(row))}<small>${when(info.submittedAt)}整卷 · 未答 ${info.blank} 题</small></span><strong>${paperDetail(info)}</strong>${icon('right',16)}</a>`});
  for(const {l,right,finishedAt,total} of listening)links.push({time:finishedAt,html:`<button type="button" data-act="open-exam" data-lesson="${esc(l.id)}"><span>${esc(l.title)}<small>${when(finishedAt)}听力模考</small></span><strong>答对 ${right} / ${total}</strong>${icon('right',16)}</button>`});
  if(!links.length)return '';
  const detail=links.sort((a,b)=>(b.time||0)-(a.time||0)).map(x=>x.html);
  const overview=submitted.length?`<section class="study-report"><h2>整卷作答</h2>
    <p>按每套最近一次交卷统计，写作和翻译不计入客观题。</p>
    <div class="learn-figures">${[['已交卷',submitted.length+' 套'],['答对',sum(submitted.map(v=>v.info),'right')+' 题'],['答错',sum(submitted.map(v=>v.info),'wrong')+' 题'],['未答',sum(submitted.map(v=>v.info),'blank')+' 题']].map(([n,v])=>'<div><small>'+n+'</small><strong>'+v+'</strong></div>').join('')}</div></section>`:'';
  const {rows:parts,skipped}=report.breakdown;
  const priority=parts.filter(s=>s.answered>=5&&s.answered>s.correct&&rows.some(r=>r.paper&&!r.done&&r.subject===s.type))
    .sort((a,b)=>a.correct/a.answered-b.correct/b.answered||b.answered-a.answered)[0];
  const drill=priority?`<button type="button" class="quiet priority-coach" data-plan="open:${priority.type}">先练${priority.type}错题 ${icon('right',16)}</button>`:'';
  const split=parts.length?`<section class="study-report"><h2>整卷题型表现</h2><p>按已作答题目计算正确率，漏答单列。</p>${gradeBars(parts)}${drill}</section>`:'';
  const note=skipped?'<p role="status" class="learning-warning">有 '+skipped+' 份成绩暂时无法逐题核对，题型分析已跳过，保留原分。</p>':'';
  const analysis=skills.length?`<section class="study-report"><h2>听力模考表现</h2><p>按每套最近一次模考统计，正确率只计算已作答的题。</p>${gradeBars(skills)}</section>`:'';
  return overview+split+note+analysis+`<section class="study-report"><h2>最近成绩</h2><div class="learn-links">${detail.slice(0,5).join('')}${detail.length>5?'<details><summary>其他 '+(detail.length-5)+' 份记录</summary>'+detail.slice(5).join('')+'</details>':''}</div></section>`;
}
function historyBlock(entries){
  if(!entries.length)return '';
  const rows=entries.map(({l,stats,title,unit,position})=>{
    const time=position?Math.max(0,position-(unit?.start??0)):0;
    const parts=[time>.1&&'听到 '+formatTime(time),stats.drafts&&stats.drafts+' 题待核对',stats.checked&&'已核对 '+stats.checked+' / '+stats.total];
    const status=parts.filter(Boolean).join(' · ')||'已打开';
    const result=stats.checked?'答对 '+stats.correct+' 题':'继续';
    return '<button type="button" data-plan="listen:'+esc(encodeURIComponent(l.id))+'"><span>'+esc(title)+
      '<small>'+status+'</small></span><strong>'+result+'</strong>'+icon('right',16)+'</button>';
  });
  const more=rows.length>4?'<details><summary>另外 '+(rows.length-4)+' 组</summary>'+rows.slice(4).join('')+'</details>':'';
  return '<section class="study-report listen-history"><h2>精听记录</h2><p>查看每组保留的答案和播放位置。重练不改变原卷成绩。</p>'+
    '<div class="learn-links">'+rows.slice(0,4).join('')+more+'</div></section>';
}
function standaloneRecords(catalog){
  if(!catalog.length)return '';
  const map=new Map(catalog.filter(p=>!p.unavailable).map(p=>[p.id,p]));
  let records;
  try{records=skillHistory(localStorage);}catch{return '';}
  const rows=[];
  for(const [key,value] of records){
    const [id,part]=key.split('.'),paper=map.get(id);
    if(!paper||(!value.submittedAt&&!value.draft.trim()&&!Object.keys(value.answers).length))continue;
    const {from,to,name}=skillParts[part];
    const detail=value.submittedAt?(from?'答对 '+value.right+' / '+(to-from+1):'查看修改稿与参考'):'继续练习';
    rows.push({at:value.updatedAt,html:'<a href="#skills/'+id+'/'+part+'"><span>'+name+'<small>'+esc(label(paper))+' · '+esc(stamp(value.updatedAt))+'</small></span><span>'+detail+' '+icon('right',16)+'</span></a>'});
  }
  if(!rows.length)return '';
  rows.sort((a,b)=>b.at-a.at);
  return '<section class="study-report"><h2>读写专项</h2><div class="learn-links">'+rows.slice(0,3).map(r=>r.html).join('')+
    '<a href="#skills"><span>进入专项练习</span>'+icon('right',16)+'</a></div></section>';
}
export function createLearningCenter({root,dialog,openModal,closeModal,toast,flush,reload,go,visible,scheduleUpdate}) {
  let busy=false;
  const notice='普通备份是明文 JSON，跨设备传输建议加密导出。不含密钥、聊天、研习室资料、进行中的听力模考及个人题库。自导试题和录音可在「我的题库」分别导出，个人题库作答仅保留在本机。';
  function show({catalog,library,saved,rows,error,outlines}){
    const report=learningReport(catalog,library,outlines),{open,again,words,next}=learningPlan(rows,saved.words);
    scheduleUpdate?.(Number.isFinite(next)?next:null);
    const {active}=report;
    const history=listeningHistory(library,saved),last=history[0];
    const tasks=[];
    if(again)tasks.push(task('due','repeat','到期复习 '+again+' 题','独立重练，答对后进入下一轮。','去巩固'));
    if(open)tasks.push(task('open','mistakes','待订正 '+open+' 题','阅读回到原文，听力回到原声。','去订正'));
    if(words)tasks.push(task('words','vocab','待复习 '+words+' 个词','每轮最多 20 个，按记忆情况安排下一次。','去复习'));
    if(!tasks.length&&last){
      const {stats,other}=last;
      if(stats.checked===stats.total&&other){
        const next='listen:'+encodeURIComponent(other.l.id)+':'+other.index;
        tasks.push(task(next,'studio','接着练一篇',other.title+' · '+formatTime(Math.ceil(other.duration)),'开始'));
      }else if(stats.checked===stats.total){
        tasks.push(task('bank','bank','这组已核对完','挑选下一组听力材料。','去选练'));
      }else tasks.push(task('listen:'+encodeURIComponent(last.l.id),'studio',stats.drafts?'还有 '+stats.drafts+' 题待核对':'继续上次精听',last.title,'继续'));
    }
    if(!tasks.length&&!active.length){
      if(library.length)tasks.push(task('starter','studio','听一段原声，试着作答','核对答案后，回听对应原句。','去精听'));
      if(catalog.length)tasks.push(task('papers','file','选一套真题','先做几题也可以，下次从上次的位置继续。','去选卷'));
    }
    const link=({row,info})=>`<a href="${practiceUrl(row.id)}"><span>${esc(label(row))}<small>${when(info.updatedAt)}${paperDetail(info)}${info.flagged?' · 标记 '+info.flagged+' 题':''}</small></span><strong>继续练习</strong>${icon('right',16)}</a>`;
    const pending=active.map(link);
    const reportsHTML=`
      ${error?'<p role="status" class="learning-warning">'+esc(error)+' <button type="button" class="quiet" data-act="reload">重新载入</button></p>':''}
      <section class="study-report"><h2>今天练什么</h2>
      ${Number.isFinite(next)&&!again&&!open&&!words?'<p>当前复习已完成，下次在 '+stamp(next)+' '+new Date(next).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})+'。</p>':''}
      <div class="plan-steps">${tasks.join('')}</div>
      ${pending.length?'<div class="learn-links">'+pending.slice(0,3).join('')+(pending.length>3?'<details><summary>还有 '+(pending.length-3)+' 份未完成的试卷</summary>'+pending.slice(3).join('')+'</details>':'')+'</div>':''}</section>
      ${schedule(rows,saved.words)}
      ${Object.values(saved.lessons||{}).some(row=>Object.keys(row?.pins||{}).length||Object.keys(row?.notes||{}).length)||Object.values(saved.words||{}).some(w=>w?.lessonId&&w?.lineId)?
        '<div class="learn-links"><button type="button" data-act="sentence-list"><span>原声随身听<small>连听收藏句、笔记和生词原句</small></span>'+icon('wave',18)+'</button></div>':''}
      ${historyBlock(history)}
      ${standaloneRecords(catalog)}
      ${reports(report,rows)}`;
    // 手机从文件选择器返回时会触发 visibilitychange。保留同一个 file 节点与预览状态，
    // 只更新其上方的进度，避免大文件还在读取时就丢掉正在导入的任务。
    const backup=root.querySelector('.learn-home > #study-backup');
    if(backup){
      const before=document.createRange();
      before.setStart(backup.parentNode,0);
      before.setEndBefore(backup);
      before.deleteContents();
      backup.insertAdjacentHTML('beforebegin',reportsHTML);
    }else root.innerHTML=`<div class="learn-home study-in">${reportsHTML}
      <section class="study-report" id="study-backup"><h2>学习备份</h2><p>记录保存在当前浏览器。换设备或清理浏览器前，请先导出。</p>
        <div class="learn-actions"><button type="button" class="outline" data-backup="save">${icon('download',17)}导出备份</button>
        <button type="button" class="quiet" data-backup="encrypt">加密导出</button>
        <button type="button" class="quiet" data-backup="restore">导入备份</button>
        <input type="file" data-file accept=".json,.tybak,application/json,application/octet-stream" aria-label="选择备份文件" hidden></div>
        <p class="learn-fine">${notice}</p><p role="status" data-backup-state></p>
      </section><footer class="learn-foot"><a href="/legal.html" target="_blank" rel="noopener noreferrer">来源与开源许可 ${icon('link',14)}</a></footer></div>`;
    const host=root.querySelector('.learn-home');
    const file=host.querySelector('[data-file]');
    host.onclick=e=>{
      const b=e.target.closest('button');
      if(!b||b.disabled||busy)return;
      if(b.dataset.plan)go(b.dataset.plan);
      if(b.hasAttribute('data-calendar')){
        const note=b.parentElement.querySelector('[role=status]');
        b.disabled=true;
        note.textContent='正在整理复习安排…';
        import('./calendar-plan.mjs').then(({createReviewCalendar})=>{
          if(!b.isConnected||!visible())return;
          // 等候模块时可能跨过午夜或到期时刻，使用与页面相同的算法重新计算下一周。
          const now=Date.now();
          const plan=createReviewCalendar(upcomingWork(rows,saved.words,now),location.origin,now);
          if(!plan){b.closest('details').remove();toast('近期暂无待导出的复习安排。');return;}
          downloadFile(plan.blob,plan.filename);
          note.textContent='已生成 '+plan.count+' 天的安排。请用日历导入 .ics 文件，重复导入可能产生多份日程。';
        }).catch(()=>{note.textContent='日历文件生成失败，请检查下载权限或刷新后再试。';})
          .finally(()=>{b.disabled=false;});
        return;
      }
      if(b.dataset.backup==='save')transfer(host,library);
      if(b.dataset.backup==='encrypt')transfer(host,library,null,true);
      if(b.dataset.backup==='restore')file.click();
    };
    file.onchange=()=>{const source=file.files[0];file.value='';if(source)transfer(host,library,source);};
  }
  function askPassword(importing,alive,wait,run){
    // 即使脚本意外中断，method=dialog 也不会把密码提交到 URL 或服务器。
    const field=(name,label,mode)=>`<label class="field">${label}
      <input name="${name}" type="password" autocomplete="${mode}" required spellcheck="false"
        autocapitalize="off" autocorrect="off" aria-describedby="backup-tip"></label>`;
    openModal('backup',importing?'解锁学习备份':'加密导出',`<form class="backup-preview" method="dialog" autocomplete="on" data-backup-password novalidate>
      <p id="backup-tip">${importing?'解锁后先核对记录，确认前不会导入。':'请设置 12 至 256 个字符的独立密码，建议用密码管理器保管。'}听页不保存密码，忘记后无法找回。</p>
      ${field('backup-password','备份密码',importing?'current-password':'new-password')}
      ${importing?'':field('backup-repeat','再次输入密码','new-password')}
      <p role="alert"></p><p role="status"></p>
      <div class="dialog-actions"><button class="outline" type="button" data-act="close-dialog">取消</button>
      <button class="primary" type="submit">${importing?'解锁并核对':'加密并下载'}</button></div></form>`);
    const form=dialog.querySelector('[data-backup-password]');
    const entry=form.elements['backup-password'],repeat=form.elements['backup-repeat'];
    const message=form.querySelector('[role=alert]'),status=form.querySelector('[role=status]');
    const current=()=>alive()&&dialog.open&&dialog.contains(form);
    const clear=()=>{entry.value='';if(repeat)repeat.value='';};
    const cleanup=()=>{
      clear();
      dialog.removeEventListener('close',dismiss);
      window.removeEventListener('pagehide',leave);
    };
    const dismiss=()=>{if(!current())cleanup();};
    const leave=()=>{if(current())closeModal();cleanup();};
    dialog.addEventListener('close',dismiss);
    window.addEventListener('pagehide',leave);
    dialog.scrollTop=0;
    entry.focus({preventScroll:true});
    form.onsubmit=async event=>{
      event.preventDefault();
      if(busy||!current())return;
      if(repeat&&entry.value!==repeat.value){
        message.textContent='两次输入的密码不一致，请重新确认。';
        repeat.value='';repeat.focus();return;
      }
      // 只在本次操作里传递密码，预览和重新核对均不持有密码。
      wait(true);
      message.textContent='';
      status.textContent=importing?'正在解锁…':'正在加密…';
      for(const el of form.querySelectorAll('input,[type=submit]'))el.disabled=true;
      try{
        const pending=run(current,entry.value);
        clear();
        await pending;
        if(current())closeModal();
      }catch(e){
        if(current()){
          status.textContent='';
          message.textContent=e.message||'处理失败，未修改当前数据。';
          for(const el of form.querySelectorAll('input,[type=submit]'))el.disabled=false;
          entry.focus();
        }
      }finally{
        wait(false);
        if(!current())cleanup();
      }
    };
  }
  async function transfer(host,library,source,protect=false){
    if(busy||!visible()||dialog.open)return;
    const status=host.querySelector('[data-backup-state]');
    const alive=()=>host.isConnected&&visible();
    const wait=v=>{busy=v;host.querySelectorAll('[data-backup]').forEach(b=>b.disabled=v);};
    wait(true);
    status.textContent=source?'正在核对备份内容…':'正在整理学习记录…';
    let api,envelope;
    try{
      api=await import('./study-transfer.js');
      if(source||protect)envelope=await import('./backup-envelope.mjs');
      if(source)protect=await envelope.encryptedBackup(source);
      if(!alive()||dialog.open)return;
      if(protect){
        envelope.requireBackupCrypto();
        status.textContent='';
        askPassword(Boolean(source),alive,wait,run);
      }else await run(()=>alive()&&!dialog.open);
    }catch(e){status.textContent=e.message||'操作失败，未修改当前数据。';}
    finally{wait(false);}

    async function run(current,password){
      // 每个异步分界处都复核原来的界面，避免取消后仍然下载，或用旧任务覆盖新弹窗。
      const input=source&&protect?await envelope.decryptBackup(source,password):source;
      if(!current())return;
      const saved=flush();
      if(source&&!saved)throw Error('本机还有未保存的修改，已暂停导入。请检查浏览器存储。');
      if(source){
        const preview=await api.previewStudy(input,{library});
        if(current())showPreview(preview);
        return;
      }
      const result=await api.exportStudy({library});
      if(!current())return;
      if(protect){
        result.blob=await envelope.encryptBackup(result.blob,password);
        result.filename=result.filename.replace(/\.json$/i,'.tybak');
      }
      if(current())offerExport(result,saved);
    }
    function offerExport(result,saved){
        const exportFile=()=>{
          downloadFile(result.blob,result.filename);
          status.textContent=(protect?'已生成加密备份，':saved?'已生成备份，':'已导出此前保存的记录，')+
            (saved?'':'未包含尚未保存的修改。')+
            countsText(result.counts)+'。'+result.warnings.join(' ');
        };
        if(saved&&!result.needsReview){exportFile();return;}
        // 配额不足时只读出此前成功写入的快照，让学生核对后再下载。不能把不完整文件说成全量备份。
        const messages=[...result.warnings];
        if(!saved)messages.unshift('浏览器未能保存最新修改。未保存的作答、听写和笔记不在文件里，先别关闭页面或清理本机数据。');
        status.textContent=messages.join(' ');
        if(!Object.values(result.counts).some(Boolean)){
          status.textContent+=' 暂无可导出的记录。';
          return;
        }
        openModal('backup','核对已保存的记录',`<div class="backup-preview">
          ${messages.map(m=>'<p>'+esc(m)+'</p>').join('')}
          <h3>本次可以导出</h3><p>${esc(countsText(result.counts))}</p>
          <div class="dialog-actions"><button class="outline" type="button" data-act="close-dialog">取消</button>
          <button class="primary" type="button" data-saved-only>${protect?'加密导出':'导出'}已保存的记录</button></div></div>`);
        dialog.scrollTop=0;
        const confirmed=dialog.querySelector('[data-saved-only]');
        confirmed.onclick=()=>{
          if(!visible()||!host.isConnected||!dialog.open||!confirmed.isConnected)return;
          try{exportFile();closeModal();}
          catch{status.textContent='无法下载备份，请检查浏览器下载权限后重试。';}
        };
    }
    function showPreview(preview){
      status.textContent='';
      const p=preview;
      openModal('backup','核对学习备份',`<div class="backup-preview">
        <p>${esc(new Date(p.createdAt).toLocaleString('zh-CN'))}</p><h3>将新增</h3><p>${esc(countsText(p.added))}</p>
        <h3>保留本机版本</h3>
        ${Object.values(p.skipped).some(Boolean)?'<p>'+esc(countsText(p.skipped))+'</p>':p.heldAnswers?'':'<p>没有冲突</p>'}
        ${p.heldAnswers?'<p>保留本机 '+p.heldAnswers+' 道精听题的作答或草稿，同题组和整卷共用的题目只计一次。</p>':''}
        <p>导入只补充缺少的记录，不会清空本机数据。${protect?'确认后记录将以明文保存在当前浏览器。':''}${p.counts.drills?'听写草稿与核对结果分别计数。':''}</p>
        ${p.warnings.map(x=>'<p>'+esc(x)+'</p>').join('')}<p role="alert"></p>
        <div class="dialog-actions"><button class="outline" type="button" data-act="close-dialog">${p.canApply?'取消':'关闭'}</button>
        ${p.canApply?'<button class="primary" type="button" data-apply-study>确认导入</button>':''}</div></div>`);
      dialog.scrollTop=0;
      const confirm=dialog.querySelector('[data-apply-study]');
      if(confirm)confirm.onclick=async()=>{
        if(!alive()||busy||!dialog.open||!dialog.contains(confirm))return;
        wait(true);confirm.disabled=true;
        const msg=dialog.querySelector('.backup-preview [role=alert]');
        msg.textContent='正在导入…';
        try{
          if(!flush())throw Error('当前学习进度未能保存，已暂停导入。');
          const done=await api.applyStudy(preview,{confirmed:true});
          reload();if(dialog.contains(confirm))closeModal();
          toast('导入完成，'+countsText(done.added));
        }catch(e){
          // 核对后若另一标签改了本机内容，旧预览永远无法安全重用。
          msg.textContent=e.message;
          confirm.textContent='重新核对';confirm.disabled=false;
          confirm.onclick=()=>{if(!busy&&alive()&&dialog.contains(confirm)){closeModal();transfer(host,library,source);}};
        }
        finally{wait(false);}
      };
    }
  }
  return {show};
}
