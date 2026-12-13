import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {materialRange} from './exam-sections.mjs';
import {retrySelection, loadRetrySheets} from './retry-sheet.mjs';

const letters = 'ABCDEFGHIJKLMNO';
const time = seconds => [Math.floor(seconds/60),Math.floor(seconds%60)].map(n=>String(n).padStart(2,'0')).join(':');
const countIn = sheet => sheet.groups.reduce((n,g)=>n+g.questions.length,0);
const badge = n => '<span class="rp-number">'+n+'.</span><span class="rp-line"></span>';
const original = href => href ? '<a class="rp-original" href="'+esc(href)+'" target="_blank" rel="noopener noreferrer">打开原卷</a>' : '';

function questionHTML(q) {
  const heading = q.type === 'passage' || q.type === 'match' ? '<span lang="en">'+esc(q.prompt)+'</span>' : '';
  const options = q.type === 'match' ? '' : '<ol lang="en" class="rp-options">'+q.options.map((value,i) =>
    '<li><b>'+letters[i]+'.</b> <span>'+esc(value)+'</span></li>').join('')+'</ol>';
  return '<div class="rp-item rp-'+q.type+'" data-rp-item="'+q.n+'"><div class="rp-prompt">'+badge(q.n)+heading+'</div>'+options+'</div>';
}

function clozeHTML(group) {
  const requested = new Set(group.questions.map(q=>q.n));
  // 没选的空也保留位置，不提前替学生填词。印本的 26% 等百分数已由 readingQuestion 恢复。
  const body = group.article.map(text=>'<p>'+esc(text).replace(/〔(\d+)〕|【(\d+)】|_+\s*(\d+)\s*_+/g,
    (match,a,b,c)=>{
      const n = Number(a||b||c);
      if (requested.has(n)) return '<b class="rp-blank">'+n+'</b>';
      return n>=26 && n<=35 ? '〔'+n+'〕' : match;
    })+'</p>').join('');
  const words = group.questions[0].options.map((value,i)=>'<li><b>'+letters[i]+'.</b> '+esc(value)+'</li>').join('');
  return '<div class="rp-passage" lang="en">'+body+'</div><div class="rp-bank"><ol lang="en">'+words+
    '</ol><div class="rp-blanks">'+group.questions.map(q=>'<span data-rp-item="'+q.n+'">'+badge(q.n)+'</span>').join('')+'</div></div>';
}

function groupHTML(sheet, group, index) {
  const {type,name,info,start,questions} = group;
  let lead = '';
  if (info) {
    // 题组提示是独立标题，绝不拼进上一题 D 项。只给原声位置，题干和证据留到答案页。
    const player = '<button type="button" class="rp-web rp-audio" data-rp-audio="'+esc(sheet.audio)+'" data-start="'+Math.floor(start)+
      '" aria-expanded="false">'+icon('volume',16)+'原声播放器</button>';
    lead = '<span class="rp-range">原卷'+esc(materialRange(info))+'　'+time(start)+'</span>'+player;
  } else if (type === 'blank') {
    lead = '<span class="rp-range">只填下划线标出的空，每词限用一次。</span>';
  } else if (type === 'match') {
    lead = '<span class="rp-range">写出对应段落的字母，同一段可选多次。</span>';
  }
  const header = '<div class="rp-kind"><h4>'+esc(name)+'</h4>'+lead+'</div>';
  let body = '';
  if (type === 'blank') body = clozeHTML(group);
  else {
    if (type !== 'listen') body = '<div class="rp-passage" lang="en">'+group.article.map(text=>{
      const line = esc(text);
      return '<p>'+(type==='match' ? line.replace(/^([A-Z])(?:[)）.．]\s*|\s+)/,'<b>$1.</b> ') : line)+'</p>';
    }).join('')+'</div>';
    body += questions.map(questionHTML).join('');
  }
  return '<section class="rp-group" data-rp-group="'+index+'">'+header+body+'</section>';
}

function answerHTML(q) {
  const correct = q.type === 'blank' ? ' · '+esc(q.options[letters.indexOf(q.key)]) : q.type === 'match' ? ' 段' : '';
  const question = q.type === 'listen' ? '<p class="rp-spoken" lang="en">'+esc(q.prompt)+'</p>' : '';
  const notes = q.refs.map(ref=>'<p><span class="rp-cite">'+(q.type==='listen' ? time(ref.start) : esc(ref.label))+'</span> '+
    '<span lang="en">'+esc(ref.text)+'</span></p>').join('');
  return '<div class="rp-answer" data-rp-answer="'+q.n+'"><h5>第 '+q.n+' 题　'+esc(q.key)+correct+'</h5>'+question+notes+'</div>';
}

function answersHTML(sheets) {
  const hasPassage = sheets.some(s=>s.groups.some(g=>g.type==='passage'));
  return '<section class="rp-answers" tabindex="-1"><h2>答案与原句</h2>'+
    (hasPassage ? '<p class="rp-note">仔细阅读按题干关键词定位参考段落，请结合全文核对。</p>' : '')+
    sheets.map(s=>'<h3 class="rp-edition">'+esc(s.title)+'</h3>'+s.groups.map(g=>'<h4 class="rp-key-title">'+esc(g.name)+'</h4>'+
      g.questions.map(answerHTML).join('')).join('')).join('')+'</section>';
}

// 无答案模式不把解析、题干或学生的旧选项渲染为隐藏节点，复制文字、另存 PDF 也不会带出答案。
export function retryPaperHTML(sheets, withAnswers = false) {
  const n = sheets.reduce((sum,s)=>sum+countIn(s),0);
  const instructions = sheets.some(s=>s.audio) ? '听力按标注的时间播放原声，题干只在录音中播出。' : '';
  return '<article class="rp-paper"><div class="rp-cover"><div><p>听页　/　大学英语四六级</p><h2>错题重练卷</h2></div>'+
    '<p class="rp-name">姓名 __________　日期 __________</p></div>'+
    '<p class="rp-note">共 '+n+' 题，沿用原卷题号。'+instructions+'</p>'+
    sheets.map(s=>'<section data-rp-edition="'+esc(s.id)+'"><h3 class="rp-edition">'+esc(s.title)+original(s.href)+'</h3>'+
      s.groups.map((g,i)=>groupHTML(s,g,i)).join('')+'</section>').join('')+
    (withAnswers ? answersHTML(sheets) : '')+'</article>';
}

function pickerHTML(papers, skipped, merged) {
  const notice = [
    skipped && skipped+' 条非真题或缺少原卷编号的记录未纳入',
    merged && merged+' 条重复记录已合并'
  ].filter(Boolean).join('，');
  if (!papers.length) return '<div class="rp-empty"><h3>没有可打印的真题</h3><p>'+esc(notice)+'。可在错题本筛选四六级真题后重试。</p></div>';
  const sections = [[1,25,'听力'],[26,35,'选词填空'],[36,45,'长篇匹配'],[46,55,'仔细阅读']];
  const large = papers.reduce((sum,p)=>sum+p.rows.length,0) > 55;
  return (notice || large ? '<p class="rp-info">'+(notice?esc(notice)+'。':'')+
    (large?'超过一套真题的题量，请勾选原卷或题号，也可以全选。':'')+'</p>' : '')+papers.map((paper,i)=>{
    const title = esc(paper.title);
    const groups = sections.map(([from,to,subject])=>{
      const items = paper.rows.filter(r=>r.n>=from && r.n<=to);
      return !items.length ? '' : '<div class="rp-pick-row"><span>'+subject+'</span><div>'+items.map(({n})=>
        '<label class="rp-pick"><input type="checkbox" data-rp-n="'+n+'" aria-label="'+title+' 第 '+n+' 题"><span>'+n+'</span></label>').join('')+'</div></div>';
    }).join('');
    return '<section class="rp-pick-set" data-rp-set="'+i+'"><label class="rp-pick-title"><input type="checkbox" data-rp-all>'+title+'</label>'+
      groups+'</section>';
  }).join('');
}

function bindSelection(host, selection, update) {
  const boxes = Array.from(host.querySelectorAll('[data-rp-set]'), set=>({
    group:set.querySelector('[data-rp-all]'), items:[...set.querySelectorAll('[data-rp-n]')]
  }));
  function reflect() {
    let selected = 0;
    for (const {group,items} of boxes) {
      const count = items.filter(x=>x.checked).length;
      group.checked = count === items.length;
      group.indeterminate = count>0 && count<items.length;
      selected += count;
    }
    update(selected);
  }
  const toggle = checked=>{
    for (const {items} of boxes) for (const box of items) box.checked = checked;
    reflect();
  };
  host.onchange = event=>{
    const group = event.target.closest('[data-rp-all]');
    if (group) {
      const i = Number(group.closest('[data-rp-set]').dataset.rpSet);
      for (const box of boxes[i].items) box.checked = group.checked;
    }
    reflect();
  };
  // 筛选超过一张完整试卷时不擅自抽题，允许勾选单卷、单题或明确全选。
  toggle(selection.count <= 55);
  return {toggle, chosen:()=>selection.papers.map((paper,i)=>({...paper,
    rows:paper.rows.filter((_,k)=>boxes[i].items[k].checked)})).filter(p=>p.rows.length)};
}

// 顶层 dialog 的滚动视口会让部分浏览器只打印第一页。打印时用普通文档流承载同一份卷面，
// 结束立即移除副本。副本不含菜单、播放器或错题列表，浏览器快捷键和页面按钮使用同一规则。
function attachPrinting(dialog, preview, life) {
  let printable;
  const clear = ()=>{ printable?.remove(); printable = null; };
  const prepare = ()=>{
    if (printable || !dialog.open || preview.hidden || document.body.classList.contains('exam-in-progress')) return;
    const paper = preview.querySelector('.rp-paper');
    if (!paper) return;
    printable = paper.cloneNode(true);
    printable.id = 'retry-print-output';
    printable.setAttribute('aria-hidden','true');
    for (const control of printable.querySelectorAll('.rp-web')) control.remove();
    document.body.append(printable);
  };
  window.addEventListener('beforeprint',prepare,{signal:life.signal});
  window.addEventListener('afterprint',clear,{signal:life.signal});
  life.signal.addEventListener('abort',clear,{once:true});
  return {clear, print:()=>{
    prepare();
    if (!printable) return;
    try { window.print(); }
    catch { clear(); throw new Error('当前浏览器未提供打印，请在系统浏览器中打开。'); }
  }};
}

function closeAudio(host) {
  const audio = host.querySelector('audio');
  if (!audio) return;
  audio.pause();
  audio.removeAttribute('src');
  audio.remove();
  host.querySelector('[data-rp-audio][aria-expanded=true]')?.setAttribute('aria-expanded','false');
  host.querySelector('.rp-audio-error')?.remove();
}

function toggleAudio(preview, button) {
  const open = button.getAttribute('aria-expanded') === 'true';
  closeAudio(preview);
  if (open) return;
  const audio = document.createElement('audio');
  audio.controls = true;
  audio.preload = 'none';
  audio.className = 'rp-web';
  audio.setAttribute('aria-label','本组听力原声');
  audio.onerror = ()=>{
    if (!audio.isConnected) return;
    const error = document.createElement('p');
    error.setAttribute('role','alert');
    error.className = 'rp-audio-error rp-web';
    error.textContent = '这段原声未能加载，可收起后重试。';
    audio.after(error);
  };
  // 展开时只提供原生控件。由学生自己点击播放，浏览器从整卷对应的材料起点开始。
  audio.src = button.dataset.rpAudio+'#t='+button.dataset.start;
  button.setAttribute('aria-expanded','true');
  button.closest('.rp-kind').after(audio);
}

export function openRetryPrint(rows, {opener} = {}) {
  if (document.getElementById('retry-print') || document.body.classList.contains('exam-in-progress')) return;
  const selection = retrySelection(rows);
  const dialog = document.createElement('dialog');
  dialog.id = 'retry-print';
  dialog.setAttribute('aria-labelledby','rp-title');
  dialog.innerHTML = '<div class="rp-head"><button type="button" data-rp-back hidden>'+icon('left',18)+'重选</button>'+
    '<h2 tabindex="-1" id="rp-title">打印重练卷</h2><button class="rp-close" type="button" data-rp-close aria-label="关闭重练卷">'+icon('close',20)+'</button></div>'+
    '<div class="rp-summary" '+(selection.count?'':'hidden')+'><span role="status" data-rp-count></span>'+
    '<div data-rp-selection><button type="button" data-rp-select>全选</button><button type="button" data-rp-clear>清空</button></div></div>'+
    '<div class="rp-scroll" role="region" aria-label="选择重练题号" tabindex="0" data-rp-picker>'+
    pickerHTML(selection.papers,selection.skipped,selection.merged)+'</div>'+
    '<div class="rp-scroll" role="region" aria-label="试卷预览" tabindex="0" data-rp-preview hidden></div>'+
    '<div role="alert" class="rp-alert" hidden></div>'+
    '<div class="rp-foot" '+(selection.count?'':'hidden')+'><label><input type="checkbox" data-rp-answers>附答案与原句</label>'+
    '<button type="button" data-rp-prepare class="rp-primary">预览重练卷</button>'+
    '<button type="button" data-rp-print class="rp-primary" hidden>打印 / 存为 PDF</button></div>';
  const $ = selector=>dialog.querySelector(selector);
  const heading = $('#rp-title'), status = $('[data-rp-count]'), error = $('.rp-alert');
  const picker = $('[data-rp-picker]'), preview = $('[data-rp-preview]'), selectionActions = $('[data-rp-selection]');
  const back = $('[data-rp-back]'), answers = $('[data-rp-answers]'), prepare = $('[data-rp-prepare]'), print = $('[data-rp-print]');
  const life = new AbortController(), events = {signal:life.signal};
  const printer = attachPrinting(dialog,preview,life);
  let request, sheets, count = 0;
  const showError = message=>{ error.hidden=!message; error.textContent=message; };
  const update = selected=>{
    count = selected;
    status.textContent = '已选 '+count+' / '+selection.count+' 题';
    prepare.disabled = !count;
    $('[data-rp-select]').disabled = count === selection.count;
    $('[data-rp-clear]').disabled = !count;
  };
  const selectionUI = bindSelection(picker,selection,update);
  const close = ()=>{
    if (life.signal.aborted) return;
    life.abort();
    request?.abort();
    closeAudio(preview);
    if (dialog.open) dialog.close();
    dialog.remove();
    if (opener?.isConnected && location.hash==='#mistakes' && !document.body.classList.contains('exam-in-progress')) {
      opener.focus({preventScroll:true});
    }
  };
  window.addEventListener('hashchange',close,events);
  window.addEventListener('pagehide',close,events);
  document.addEventListener('tingye:exam-lock',close,events);
  dialog.addEventListener('close',close,events);
  let outside = false;
  const onBackdrop = e=>{
    if (e.target !== dialog) return false;
    const box = dialog.getBoundingClientRect();
    return e.clientX<box.left || e.clientX>box.right || e.clientY<box.top || e.clientY>box.bottom;
  };
  dialog.onpointerdown = e=>{outside = onBackdrop(e);};
  dialog.onclick = e=>{if (outside && onBackdrop(e)) close();};
  $('[data-rp-close]').onclick = close;
  $('[data-rp-select]').onclick = ()=>selectionUI.toggle(true);
  $('[data-rp-clear]').onclick = ()=>selectionUI.toggle(false);
  preview.onclick = event=>{
    const button = event.target.closest('[data-rp-audio]');
    if (button) toggleAudio(preview,button);
  };
  function returnToSelection() {
    request?.abort();
    request = null;
    sheets = null;
    printer.clear();
    closeAudio(preview);
    preview.replaceChildren();
    heading.textContent = '打印重练卷';
    preview.hidden = back.hidden = print.hidden = true;
    picker.hidden = selectionActions.hidden = prepare.hidden = false;
    answers.disabled = false;
    update(count);
    showError('');
    heading.focus({preventScroll:true});
  }
  back.onclick = returnToSelection;
  answers.onchange = ()=>{
    printer.clear();
    if (!sheets) return;
    const paper = preview.querySelector('.rp-paper');
    if (answers.checked) paper.insertAdjacentHTML('beforeend',answersHTML(sheets));
    else paper.querySelector('.rp-answers')?.remove();
    status.textContent = previewSummary();
  };
  function previewSummary() {
    return count+' 题 · A4 纵向 · '+(answers.checked?'答案另起一页':'不含答案');
  }
  prepare.onclick = async ()=>{
    if (request || !count) return;
    const abort = request = new AbortController();
    const selected = selectionUI.chosen();
    const current = ()=>request===abort && !life.signal.aborted && dialog.open;
    showError('');
    picker.hidden = selectionActions.hidden = prepare.hidden = answers.disabled = true;
    preview.hidden = back.hidden = false;
    heading.textContent = '整理原卷';
    heading.focus({preventScroll:true});
    status.textContent = '正在核对原题和原句…';
    preview.innerHTML = '<p class="rp-info">按材料整理题目，完成后可预览。</p>';
    try {
      const result = await loadRetrySheets(selected,{signal:abort.signal,progress:(done,total)=>{
        if (current() && total>1) status.textContent = '已核对 '+done+' / '+total+' 套';
      }});
      if (!current() || !result) return;
      if (result.missing.length) {
        returnToSelection();
        const titles = result.missing.slice(0,2).map(s=>s.title).join('、');
        showError('未能核对'+titles+(result.missing.length>2?'等 '+result.missing.length+' 套':'')+'的题面或原句。请重试，或取消勾选相应试卷。');
        return;
      }
      sheets = result.sheets;
      preview.innerHTML = retryPaperHTML(sheets,answers.checked);
      preview.scrollTop = 0;
      heading.textContent = '重练卷预览';
      status.textContent = previewSummary();
      print.hidden = answers.disabled = false;
      heading.focus({preventScroll:true});
    } catch {
      if (current()) {
        returnToSelection();
        showError('重练卷暂时无法生成，请检查网络后重试。');
      }
    }
  };
  print.onclick = ()=>{
    if (!sheets || print.hidden) return;
    try { printer.print(); }
    catch (problem) { showError(problem.message); }
  };
  document.body.append(dialog);
  dialog.showModal();
  heading.focus({preventScroll:true});
  return dialog;
}

