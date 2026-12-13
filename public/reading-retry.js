import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {label, practiceUrl} from './paper-attempt.js';
import {readingSource} from './paper-tutor.mjs';
import {paperContext, studyRoomEnabled, studyRoomUrl} from './study-room.js';
import {gradeReview, nextReviewDue} from './review-schedule.mjs';

const paperId = /^cet[46]-\d{4}-(?:0[1-9]|1[0-2])-[123]$/;
const isRow = row => row?.part === 'reading' && typeof row.paper === 'string' && paperId.test(row.paper)
  && Number.isInteger(row.n) && row.n >= 26 && row.n <= 55;
const correctionKey = row => 'tingye.correction.' + row.paper + '.reading.' + row.n;
const attemptKey = row => 'tingye.paper.' + row.paper + '.attempt';
const blank = /〔(\d+)〕|【(\d+)】|_+\s*(\d+)\s*_+/g;
const tidy = value => value.replace(/\s+/g, ' ').trim();
const paragraphs = text => text.split(/\n\s*\n/).map(tidy).filter(Boolean);
const validOption = value => typeof value === 'string' && value.trim();

// 印本有双栏排序、下划线和全角括号等差异。先验证“题号、原文、答案”能一一对应，再允许判分。
export function readingQuestion(paper, n) {
  const field = paper?.reading;
  if (!Number.isInteger(n) || n < 26 || n > 55 || !Array.isArray(field?.blocks)) return null;
  const blocks = field.blocks.filter(b => Array.isArray(b?.questions) && b.questions.some(q => q?.n === n));
  if (blocks.length !== 1) return null;
  const [block] = blocks;
  const matches = block.questions.filter(q => q?.n === n);
  const [q] = matches;
  if (matches.length !== 1 || !validOption(block.article) || !validOption(q.stem) ||
      !validOption(q.key) || field.keys?.[n] !== q.key || !Object.hasOwn(q.options || {}, q.key)) return null;
  const letters = Object.keys(q.options).sort();
  if (letters.length < 2 || letters.some(k => !/^[A-Z]$/.test(k) || !validOption(q.options[k]))) return null;
  const type = n < 36 ? 'blank' : n < 46 ? 'match' : 'passage';
  const stem = type === 'blank' ? '选择填入第 ' + n + ' 空的单词' : tidy(q.stem.replace(/^\s*\d{2}[.．)）]\s*/, ''));
  const title = {blank:'选词填空', match:'长篇匹配', passage:'仔细阅读'}[type];
  const article = block.article.replace(/〔(\d+)〕(?=\s*%)/g, '$1');
  const sections = paragraphs(article);
  if (type === 'blank') {
    const count = [...article.matchAll(blank)].filter(([,a,b,c]) => Number(a || b || c) === n).length;
    if (count !== 1 || letters.join('') !== 'ABCDEFGHIJKLMNO') return null;
  } else if (type === 'match') {
    if (sections.length !== letters.length || sections.some((text, i) =>
      !new RegExp('^' + letters[i] + '(?:[)）.．]\\s*|\\s+)\\S').test(text))) return null;
  } else if (letters.join('') !== 'ABCD') return null;
  const source = readingSource(paper, n);
  if (!source?.excerpts.length || !stem) return null;
  return {n, title, type, stem, letters, sections, q, source};
}

function readSnapshot(row) {
  try {
    const raw = localStorage.getItem(correctionKey(row));
    const stored = JSON.parse(raw);
    if (!isRow(stored) || stored.paper !== row.paper || stored.n !== row.n || typeof stored.done !== 'boolean') return null;
    return {raw, stored, phase:localStorage.getItem(attemptKey(row))};
  } catch {
    return null;
  }
}

// 全卷交卷和错题重练用同一把锁。即使浏览器没有 Web Locks，写之前也要核对两份快照。
export function writeReadingRetry(snapshot, updated, storage) {
  try {
    if (!snapshot || snapshot.raw !== storage.getItem(correctionKey(updated)) ||
        snapshot.phase !== storage.getItem(attemptKey(updated))) return 'stale';
    storage.setItem(correctionKey(updated), JSON.stringify(updated));
    return 'saved';
  } catch {
    return 'unavailable';
  }
}

function clozeText(text, number) {
  return esc(text).replace(blank, (raw,a,b,c) => {
    const n = Number(a || b || c);
    if (n === number) return '<mark data-retry-blank>' + n + '</mark>';
    return n >= 26 && n <= 35 ? '<span class="rr-blank">' + n + '</span>' : raw;
  });
}

function articleHTML(item) {
  const {n, type, letters, sections, source} = item;
  if (type === 'blank') return sections.map(p => '<p>' + clozeText(p, n) + '</p>').join('');
  if (type === 'match') return sections.map((text, i) => {
    const k = letters[i];
    return `<p class="rr-paragraph" data-rr-ref="${k}"><button type="button" data-rr-letter="${k}"
      aria-pressed="false" lang="zh-CN" tabindex="-1" aria-label="选择 ${k} 段">${k}</button><span>${esc(text.replace(/^[A-Z][)）.．]?\s*/, ''))}</span></p>`;
  }).join('');
  // 原卷缺少分段时，沿用讲题模块按完整句子切出的片段，定位按钮与 AI 看到的原文一致。
  return source.excerpts.map(({text},i) => `<p data-rr-ref="${i}">${esc(text)}</p>`).join('');
}

function questionHTML(item) {
  const {n, type, stem, source, letters, q} = item;
  const hint = type === 'blank'
    ? '<p class="rr-context" lang="en">' + clozeText(source.excerpts[0].text,n) + '</p>'
    : type === 'match' ? '<p class="rr-hint">选择与这句话相符的段落。</p>' : '';
  const choices = letters.map(k => {
    const content = type === 'match' ? '' : '<span lang="en">' + esc(q.options[k]) + '</span>';
    return `<label><input type="radio" name="reading-choice" value="${k}">
      <span class="rr-tile"><b>${k}</b>${content}</span></label>`;
  }).join('');
  return `<h3 id="rr-prompt"${type === 'blank' ? '' : ' lang="en"'}>${esc(stem)}</h3>${hint}
    <div class="rr-options" role="radiogroup" aria-labelledby="rr-prompt">${choices}</div>`;
}

function feedbackHTML(paper, item, updated, source) {
  const {n, type, q} = item;
  const {done, review} = updated;
  const correct = q.key + (type === 'match' ? ' 段' : type === 'blank' ? ' · ' + esc(q.options[q.key]) : '');
  const result = done ? '答对了，选 ' + correct : '你选了 ' + review.choice + '，正确答案是 ' + correct;
  const references = type === 'blank' ? '<button type="button" data-rr-locate="blank">回到原句</button>'
    : source.indexes.map(index => {
      const text = source.excerpts[index].label;
      const id = type === 'match' ? text[0] : index;
      const prefix = type !== 'match' ? '查看' : id === q.key ? '正确段落 ' : '你的选择 ';
      return `<button type="button" data-rr-locate="${id}">${prefix}${esc(text)}</button>`;
    }).join('');
  const room = studyRoomEnabled
    ? `<a data-rr-room href="${esc(studyRoomUrl(paperContext(paper,label(paper),'reading',n,review.choice)))}">带到研习室${icon('right',14)}</a>`
    : '';
  return `<div class="rr-result" data-right="${done}">
      <h4 tabindex="-1">${result}</h4><p class="rr-save" role="status"></p>
      <button type="button" data-rr-save hidden>重新保存</button>
    </div>
    <div class="rr-refs">${references}</div>
    ${type === 'passage' ? '<p class="rr-hint">按题干和答案用词推荐片段，请结合全文核对。</p>' : ''}
    <div class="rr-study"><button type="button" data-rr-ask>${icon('spark',17)}AI 讲题</button>${room}</div>`;
}

function savedText(row) {
  if (!row.done) return '已保留在待订正中。';
  const due = nextReviewDue(row);
  if (due === null) return '已完成本题的 4 轮复习。';
  const next = new Date(due);
  return '已订正，' + (next.getMonth()+1) + ' 月 ' + next.getDate() + ' 日再练。';
}

function queueFrom(row, queue) {
  const rows = Array.isArray(queue) ? queue.filter(isRow) : [];
  const current = rows.findIndex(r => correctionKey(r) === correctionKey(row));
  const tail = current < 0 ? rows : rows.slice(current + 1);
  return [...new Map([row, ...tail].map(x => [correctionKey(x), x])).values()];
}

function exerciseHTML(row, item) {
  const prompt = item.type === 'blank' ? '' : `<div class="rr-reader-prompt"><strong lang="en">${esc(item.stem)}</strong>
    ${item.type === 'match' ? '<small>点段落前的字母作答。</small>' : ''}</div>`;
  return `<div class="rr-switch" role="group" aria-label="切换阅读内容">
      <button type="button" data-rr-pane="question" aria-controls="rr-question" aria-pressed="true">题目</button>
      <button type="button" data-rr-pane="article" aria-controls="rr-original" aria-pressed="false">原文</button>
    </div>
    <form class="rr-form" data-kind="${item.type}" data-pane="question">
      ${prompt}<article class="rr-article" id="rr-original" tabindex="0" aria-label="阅读原文" lang="en">${articleHTML(item)}</article>
      <section id="rr-question" class="rr-side" tabindex="0" aria-labelledby="rr-prompt">
        <div class="rr-question">${questionHTML(item)}</div>
        <div class="rr-feedback"></div>
      </section>
      <footer class="rr-foot">
        <a href="${esc(practiceUrl(row.paper,'q' + row.n))}">${icon('file',17)}回原卷</a>
        <span>重做不影响整卷成绩</span>
        <button class="rr-primary" type="submit" disabled>核对答案</button>
      </footer>
    </form>`;
}

// 保持原文和题目两个独立的滚动位置。避免 scrollIntoView 同时移动背景错题列表。
function reveal(container, el) {
  if (!el || !container.clientHeight) return;
  const gap = el.getBoundingClientRect().top - container.getBoundingClientRect().top;
  container.scrollTop += gap - Math.min(100, container.clientHeight * .2);
}

function activateExercise(dialog, paper, item, snapshot, {next, more, onChange, onSaveError}) {
  const row = snapshot.stored;
  const form = dialog.querySelector('.rr-form');
  const article = form.querySelector('.rr-article');
  const side = form.querySelector('.rr-side');
  const feedback = form.querySelector('.rr-feedback');
  const primary = form.querySelector('.rr-primary');
  const inputs = Array.from(form.querySelectorAll('input'));
  const tabs = dialog.querySelectorAll('[data-rr-pane]');
  const ref = id => article.querySelector(id === 'blank' ? '[data-retry-blank]' : '[data-rr-ref="' + id + '"]');
  let choice = '', updated = null, pending = false;
  let pendingTarget = item.type === 'blank' ? 'blank' : null;

  function switchPane(name, target) {
    form.dataset.pane = name;
    for (const tab of tabs) tab.setAttribute('aria-pressed',String(tab.dataset.rrPane === name));
    // 手机隐藏面板没有高度，切回原文时再定位，避免核对后仍停留在误选段落。
    if (target) pendingTarget = target;
    if (pendingTarget && article.clientHeight) {
      reveal(article, ref(pendingTarget));
      pendingTarget = null;
    }
  }
  for (const tab of tabs) tab.onclick = () => switchPane(tab.dataset.rrPane);
  switchPane(item.type === 'match' ? 'article' : 'question');

  function select(k, fromText = false) {
    if (updated || !item.letters.includes(k)) return;
    choice = k;
    for (const input of inputs) input.checked = input.value === k;
    for (const button of article.querySelectorAll('[data-rr-letter]')) {
      button.setAttribute('aria-pressed', String(button.dataset.rrLetter === k));
    }
    for (const el of form.querySelectorAll('[data-retry-blank]')) el.textContent = item.q.options[k];
    if (item.type === 'match' && !fromText) switchPane('question', k);
    primary.disabled = false;
    primary.textContent = '核对答案 · ' + k;
  }
  form.onchange = event => select(event.target.value);
  article.onclick = event => {
    const button = event.target.closest('[data-rr-letter]');
    if (button) select(button.dataset.rrLetter, true);
  };
  dialog.onkeydown = event => {
    if (updated || event.ctrlKey || event.altKey || event.metaKey || event.isComposing || !/^[a-z]$/i.test(event.key)) return;
    const k = event.key.toUpperCase();
    if (!item.letters.includes(k)) return;
    event.preventDefault();
    switchPane('question');
    select(k);
    inputs.find(input => input.value === k)?.focus();
  };

  async function save() {
    if (pending) return;
    pending = true;
    // 等待本题保存结果再翻页，以免跳过保存失败的提示。仍可按 Esc 关闭或查看原文。
    primary.disabled = true;
    const status = feedback.querySelector('.rr-save');
    const retry = feedback.querySelector('[data-rr-save]');
    retry.hidden = true;
    status.textContent = '正在保存…';
    let state;
    const write = () => writeReadingRetry(snapshot, updated, localStorage);
    try {
      // 忙时保留本次作答供重试，避免一直等另一标签页释放锁。
      state = navigator.locks ? await navigator.locks.request(attemptKey(row), {ifAvailable:true},
        lock => lock ? write() : 'busy') : write();
    } catch {
      state = 'unavailable';
    }
    pending = false;
    primary.disabled = false;
    if (state === 'saved') {
      status.setAttribute('role','status');
      status.textContent = savedText(updated);
      onChange?.(updated);
    } else {
      status.textContent = state === 'stale' ? '原卷或错题记录已更新。本次未保存，请返回错题本重新打开。'
        : state === 'busy' ? '另一页正在保存这份卷，本次尚未保存。' : '未保存。请检查浏览器存储权限和剩余空间。';
      status.setAttribute('role','alert');
      retry.hidden = state === 'stale';
      retry.onclick = save;
      if (!dialog.isConnected) onSaveError?.(status.textContent);
    }
  }

  form.onsubmit = event => {
    event.preventDefault();
    if (!choice || updated) return;
    const source = readingSource(paper, item.n, choice);
    const key = item.q.key;
    updated = gradeReview(row, choice, key);
    for (const input of inputs) {
      input.disabled = true;
      if (input.value === key || input.checked) input.parentElement.dataset.mark = input.value === key ? 'right' : 'wrong';
    }
    for (const button of article.querySelectorAll('button')) button.disabled = true;
    for (const blank of form.querySelectorAll('[data-retry-blank]')) blank.textContent = item.q.options[key];
    if (item.type === 'match') ref(choice).dataset.mark = 'wrong';
    if (item.type !== 'blank') {
      for (const id of item.type === 'match' ? [key] : source.indexes) ref(id).dataset.mark = item.type === 'match' ? 'right' : 'suggested';
    }
    feedback.innerHTML = feedbackHTML(paper, item, updated, source);
    form.classList.add('rr-graded');
    switchPane('question', item.type === 'blank' ? 'blank' : item.type === 'match' ? key : String(source.indexes[0]));
    side.scrollTop = 0;
    feedback.querySelector('h4').focus({preventScroll:true});
    for (const link of feedback.querySelectorAll('[data-rr-locate]')) {
      link.onclick = () => {
        switchPane('article', link.dataset.rrLocate);
        article.focus({preventScroll:true});
      };
    }
    feedback.querySelector('[data-rr-ask]').onclick = () => {
      document.dispatchEvent(new CustomEvent('paper-tutor', {detail:{
        kind:'paper', id:row.paper, title:label(paper)+' · 阅读', number:row.n, part:'reading', selected:choice, reading:source
      }}));
    };
    primary.type = 'button';
    primary.innerHTML = more ? '下一题 ' + icon('right',16) : '完成练习';
    primary.onclick = next;
    save();
  };
}

// 入口只接收错题记录。没有真实题面、有效参考答案或可核对的原文时，允许回原卷，不猜测打分。
export function openReadingRetry(row, {queue = [], onChange, onClose, onSaveError} = {}) {
  if (!isRow(row) || document.getElementById('reading-retry') || document.body.classList.contains('exam-in-progress')) return;
  const rows = queueFrom(row, queue);
  const dialog = document.createElement('dialog');
  dialog.id = 'reading-retry';
  dialog.setAttribute('aria-labelledby','rr-heading');
  dialog.innerHTML = `<header class="rr-head">
      <div><h2 id="rr-heading" tabindex="-1">阅读重练</h2><p class="rr-meta"></p></div>
      <span class="rr-counter"></span><button type="button" aria-label="关闭重练">${icon('close',21)}</button>
    </header><div class="rr-main"></div>`;
  const heading = dialog.querySelector('#rr-heading');
  const content = dialog.querySelector('.rr-main');
  const life = new AbortController();
  let index = 0, cached = null, request, suspended = false;
  const originalHash = location.hash;
  function cleanup() {
    if (life.signal.aborted) return;
    life.abort();
    request?.abort();
    dialog.remove();
    onClose?.();
  }
  function close() {
    if (dialog.open) dialog.close();
    else cleanup();
  }
  dialog.onclose = () => {
    if (!dialog.open && !suspended) cleanup();
  };
  dialog.querySelector('.rr-head button').onclick = close;
  window.addEventListener('hashchange', close, {signal:life.signal});
  // 打开嵌入式研习室时暂时退出顶层模态，返回后复用原来的答案、文章和滚动位置。
  document.addEventListener('tingye-room-visibility', () => {
    if (document.body.hasAttribute('data-study-open') && dialog.open) {
      suspended = true;
      dialog.close();
    } else if (suspended && !document.body.hasAttribute('data-study-open')) {
      suspended = false;
      if (location.hash !== originalHash) return cleanup();
      dialog.showModal();
      dialog.querySelector('[data-rr-room]')?.focus({preventScroll:true});
    }
  }, {signal:life.signal});

  function next() {
    if (++index < rows.length) load();
    else close();
  }
  async function load() {
    request?.abort();
    const current = request = new AbortController();
    const itemRow = rows[index];
    const more = index < rows.length - 1;
    dialog.onkeydown = null;
    heading.textContent = '阅读重练 · 第 ' + itemRow.n + ' 题';
    heading.focus({preventScroll:true});
    dialog.querySelector('.rr-counter').textContent = rows.length > 1 ? (index+1) + ' / ' + rows.length : '';
    dialog.querySelector('.rr-meta').textContent = '';
    content.innerHTML = '<p class="rr-state" role="status">正在读取原题…</p>';
    const fail = message => {
      cached = null;
      content.innerHTML = `<div class="rr-state"><p role="alert">${esc(message)}</p>
        <div><a href="${esc(practiceUrl(itemRow.paper,'q' + itemRow.n))}">回原卷</a>
        <button type="button" class="rr-primary">重新加载</button>
        ${more ? '<button type="button" data-rr-skip>跳过此题</button>' : ''}</div></div>`;
      content.querySelector('.rr-primary').onclick = load;
      if (more) content.querySelector('[data-rr-skip]').onclick = next;
    };
    const snapshot = readSnapshot(itemRow);
    if (!snapshot) return fail('未能读取这道错题，请检查当前浏览器中的学习记录。');
    const timer = setTimeout(() => current.abort(), 15000);
    try {
      if (cached?.id !== itemRow.paper) {
        const res = await fetch('/api/papers/' + itemRow.paper, {signal:current.signal});
        if (!res.ok) return fail(res.status === 404 ? '本站暂未收录这份卷子。' : '暂时无法读取原卷，请稍后重试。');
        const data = await res.json();
        if (!dialog.isConnected || request !== current) return;
        if (data?.id !== itemRow.paper) return fail('原卷与错题记录不一致，已暂停判分。');
        cached = data;
      }
      const item = readingQuestion(cached, itemRow.n);
      if (!item) return fail('这道题的原文或选项不完整，请回原卷核对。');
      heading.textContent = item.title + ' · 第 ' + item.n + ' 题';
      dialog.querySelector('.rr-meta').textContent = label(cached);
      content.innerHTML = exerciseHTML(itemRow, item);
      activateExercise(dialog, cached, item, snapshot, {next, more, onChange, onSaveError});
    } catch {
      if (dialog.isConnected && request === current) fail(current.signal.aborted
        ? '读取试卷超时，请重试。' : '未能打开原题，请检查网络后重试。');
    } finally {
      clearTimeout(timer);
    }
  }
  document.body.append(dialog);
  dialog.showModal();
  load();
  return dialog;
}
