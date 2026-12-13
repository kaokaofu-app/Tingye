import {escapeHtml as esc} from './html.js';
import {icon} from './icons.js';
import {fields,parseQuestions,database,get,transaction,savePaper,saveProgress,correct,removePaper} from './personal-bank.mjs';
import {decodeWordFile} from './word-import.js';
import {openMedia} from './local-listening.js';

const home='#papers/mine';
const button=(name,label,kind='outline')=>`<button type="button" class="${kind}" data-mine="${name}">${label}</button>`;
const letter=i=>'ABCDEF'[i];
const fileDownload=(name,content,mime)=>{
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob([content],{type:mime}));
  a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
};
const failure=e=>e?.name==='QuotaExceededError'?'本机空间不足，请先导出不再使用的题库。':e.message||'本机操作未完成，请检查存储权限。';
const sample='Which day comes after Friday?,Thursday,Saturday,Monday,Sunday,B,Friday 的下一天是 Saturday。,,,\nI usually ___ to school on foot.,,,,,go,主语是 I，表示习惯用一般现在时。,,,';

export async function showPersonalPapers(root,id,signal){
  const db=await database();
  if(signal.aborted){db.close();return;}
  signal.addEventListener('abort',()=>db.close(),{once:true});
  const $=selector=>root.querySelector(selector);
  const find=name=>$('[data-mine="'+name+'"]');
  const message=value=>{if(!signal.aborted)$('[data-message]').textContent=value;};
  function render(title,body,action=''){
    if(signal.aborted)return;
    root.innerHTML=`<div class="personal study-in"><a class="mine-back" href="${id?home:'#papers'}">${icon('left',15)}${id?'我的题库':'历年真题'}</a>
      <header><h1>${esc(title)}</h1>${action}</header><p role="alert" data-message></p>${body}</div>`;
  }
  async function overview(){
    const [sheets,states]=await Promise.all([get(db,'sheets'),get(db,'progress')]);
    if(signal.aborted)return;
    const progress=new Map(states.map(row=>[row.id,row]));
    sheets.sort((a,b)=>b.created-a.created);
    render('我的题库',`<p class="mine-hint">仅保存在当前浏览器。题目和录音可分别导出，清理网站数据会丢失作答记录。</p>
      <div class="mine-list">${sheets.map(row=>{
        const state=progress.get(row.id);
        const done=state.order.filter(n=>state.answers[n]?.trim()).length;
        const score=state.order.filter(n=>correct(row.questions[n],state.answers[n])).length;
        return `<article><a href="${home}/${row.id}"><strong>${esc(row.title)}</strong>
        <small>${esc(row.level)} · ${row.questions.length} 题${row.audio?' · 含录音':''} · ${state.submitted?'答对 '+score+' / '+state.order.length:'已答 '+done+' / '+state.order.length}</small></a>
        <div>${button('export','导出题目','quiet')}${row.audio?button('audio','保存录音','quiet'):''}${button('remove','移除','quiet')}</div></article>`;
      }).join('')}</div><div data-import></div>`,sheets.length?button('new',icon('plus',17)+'导入题库','primary'):'');
    if(!sheets.length)importForm();
    else find('new').onclick=importForm;
    root.querySelectorAll('.mine-list article').forEach((node,i)=>{
      const row=sheets[i],state=progress.get(row.id);
      node.querySelector('[data-mine=export]').onclick=()=>{
        const copy={title:row.title,level:row.level,questions:row.questions};
        fileDownload(row.title.replace(/[\\/:*?"<>|]/g,'-')+'.json',JSON.stringify(copy),'application/json');
        message('题目文件包含解析，不含作答。'+(row.audio?'录音请单独保存。':''));
      };
      const audioButton=node.querySelector('[data-mine=audio]');
      if(audioButton)audioButton.onclick=async()=>{
        try{
          const media=await get(db,'media',row.id);
          if(signal.aborted)return;
          if(!media)throw Error('没有找到录音，请刷新后重试。');
          const a=document.createElement('a');
          a.href=URL.createObjectURL(media);a.download=row.audio;
          a.click();setTimeout(()=>URL.revokeObjectURL(a.href),60000);
        }catch(e){message(failure(e));}
      };
      node.querySelector('[data-mine=remove]').onclick=()=>{
        const area=node.querySelector('div');
        area.innerHTML=`<span>同时移除本机进度和录音？</span>${button('cancel','取消','quiet')}${button('confirm','确认移除')}`;
        area.querySelector('[data-mine=cancel]').onclick=()=>overview();
        area.querySelector('[data-mine=confirm]').onclick=async()=>{
          try{await removePaper(db,row.id,state.revision);if(!signal.aborted)await overview();}catch(e){message(failure(e));}
        };
      };
    });
  }

  function importForm(){
    const target=$('[data-import]');
    if(target.firstChild){target.scrollIntoView({block:'start'});return;}
    target.innerHTML=`<form class="mine-form">
      <header><h2>导入题库</h2>${button('template','下载 CSV 模板','quiet')}</header>
      <div class="mine-fields"><label class="field">题库名称<input name="title" autocomplete="off" maxlength="80" placeholder="例如：高二期中阅读"></label>
      <label class="field">学习阶段<select name="level"><option>高中</option><option>大学</option><option>通用</option></select></label></div>
      <label class="field">题目文件 · CSV、TSV、TXT 或 JSON，最多 300 题<input type="file" name="file" accept=".txt,.tsv,.csv,.json"></label>
      <label class="field">也可以粘贴表格或 JSON<textarea rows="5" spellcheck="false" name="source" maxlength="2000000" placeholder="题目　A　B　C　D　答案　解析"></textarea></label>
      <details><summary>格式与示例</summary>
        <p>表格第一行写列名。题目和答案必填，其他列可省略。选择题填选项字母，填空题留空所有选项，多个可接受答案用 | 分隔。填空忽略大小写与多余空白。</p>
        <pre>${esc(fields.join(',')+'\n'+sample)}</pre>
        <p>同一材料的题填相同的「材料」。材料随题展示，「原文」和「解析」只在交卷后出现。「开始秒」指向录音中的原句。</p>
        <p>JSON 示例</p><pre>${esc(JSON.stringify([{question:'What is 2 + 2?',options:['3','4'],answer:'B',explanation:'2 + 2 = 4'}],null,2))}</pre>
      </details>
      <label class="field">配套录音 · 可选，最多 100 MB<input type="file" name="audio" accept=".mp3,.m4a,.wav,.ogg,.flac,.aac"></label>
      <div class="mine-ops">${button('preview','预览题目','primary')}${button('cancel','取消','quiet')}</div>
      <div role="status" data-preview></div></form>`;
    const form=target.firstElementChild,fieldsIn=form.elements,preview=$('[data-preview]');
    const {file,source,audio,level}=fieldsIn,title=fieldsIn.namedItem('title');
    let ticket=0,task,saving=false,titleEdited=false,levelEdited=false;
    title.oninput=()=>{titleEdited=!!title.value.trim();};
    level.onchange=()=>{levelEdited=true;};
    const invalidate=()=>{ticket++;task?.abort();preview.replaceChildren();};
    form.onsubmit=e=>e.preventDefault();
    form.oninput=invalidate;
    source.oninput=()=>{file.value='';};
    file.onchange=()=>{
      invalidate();const f=file.files[0];if(!f)return;
      source.value='';if(!titleEdited)title.value=f.name.replace(/\.[^.]+$/,'').slice(0,80);
    };
    find('cancel').onclick=()=>{
      invalidate();
      if(find('new')){target.replaceChildren();find('new').focus();}
      else location.hash='#papers';
    };
    find('template').onclick=()=>fileDownload('听页-题库模板.csv','\ufeff'+fields.join(',')+'\n'+sample,'text/csv;charset=utf-8');
    find('preview').onclick=async()=>{
      invalidate();
      const mine=ticket;
      const live=()=>mine===ticket&&form.isConnected&&!signal.aborted;
      try{
        const f=file.files[0],recording=audio.files[0];
        if(f&&(!/\.(csv|tsv|json|txt)$/i.test(f.name)||f.size>2_000_000))throw Error('请选择不超过 2 MB 的题目文件。');
        const text=f?decodeWordFile(new Uint8Array(await f.arrayBuffer())).text:source.value;
        if(!live())return;
        const meta={},questions=parseQuestions(text,meta);
        if(meta.title&&!titleEdited)title.value=meta.title;
        if(meta.level&&!levelEdited)level.value=meta.level;
        if(!title.value.trim())title.value='练习 · '+questions[0].question.slice(0,42);
        if(recording){
          if(!/\.(mp3|m4a|wav|ogg|flac|aac)$/i.test(recording.name)||recording.size>100*1024*1024)throw Error('请选不超过 100 MB 的 MP3、M4A、WAV、OGG、FLAC 或 AAC。');
          preview.textContent='正在核对录音时长…';
          const job=task=new AbortController();
          try{
            const media=await openMedia(recording,AbortSignal.any([job.signal,signal]));
            if(questions.some(q=>q.start!==null&&q.start>=media.duration))throw Error('有题目的开始秒超出了录音时长。');
          }finally{job.abort();}
        }
        if(!live())return;
        const choices=questions.filter(q=>q.options.length).length;
        preview.innerHTML=`<h3>${questions.length} 题 · 选择 ${choices} · 填空 ${questions.length-choices}</h3>
          ${!recording&&questions.some(q=>q.start!==null)?'<p>已填写时间，但没有附带录音。可以先作为文字题练习。</p>':''}
          <ol>${questions.map(q=>`<li>${esc(q.question)}</li>`).join('')}</ol>${button('save','确认导入','primary')}`;
        preview.scrollIntoView({block:'nearest'});
        find('save').onclick=async()=>{
          if(!live()||saving)return;
          saving=true;const controls=[...form.elements];controls.forEach(el=>el.disabled=true);
          try{
            const key=await savePaper(db,{title:title.value.trim(),level:level.value,questions,audio:recording||null});
            if(live())location.hash=home+'/'+key;
          }catch(e){if(live())preview.textContent=failure(e);}
          finally{saving=false;controls.forEach(el=>el.disabled=false);}
        };
      }catch(e){if(live())preview.textContent=failure(e);}
    };
    if(find('new'))target.scrollIntoView({block:'start'});
  }

  async function study(){
    const [row,initial,blob]=await Promise.all(['sheets','progress','media'].map(store=>get(db,store,id)));
    if(signal.aborted)return;
    if(!row||!initial){render('找不到这份题库','<p>请在导入它的浏览器中打开，或返回「我的题库」重新导入。</p>');return;}
    const {questions}=row;
    let state=initial,media,problem=false;
    if(blob){
      try{
        media=await openMedia(blob,signal);
        media.controls=true;media.muted=false;
      }catch{problem=true;}
      if(signal.aborted)return;
    }
    const misses=()=>state.order.filter(i=>!correct(questions[i],state.answers[i]));
    const count=()=>state.order.filter(i=>state.answers[i]?.trim()).length;
    function draw(){
      const review=state.submitted,missed=misses();
      render(row.title,`<div class="mine-toolbar">
        <span data-counter>${review?`答对 ${state.order.length-missed.length} / ${state.order.length} 题`:`已答 ${count()} / ${state.order.length} 题`}</span>
        <span class="mine-actions">${review?(missed.length?button('retry','只练错题','primary'):'')+button('reset','全部重练'):button('submit','交卷','primary')}</span>
        <div data-audio></div><div data-confirm hidden></div></div>
        <div class="mine-test">${state.order.map((n,k)=>{
          const q=questions[n],value=state.answers[n]||'',right=correct(q,value);
          const passage=q.passage&&q.passage!==questions[state.order[k-1]]?.passage?`<div class="mine-passage">${esc(q.passage)}</div>`:'';
          const response=q.options.length?q.options.map((opt,i)=>`<label class="${review&&q.answer===letter(i)?'mine-correct':''}">
            <input type="radio" name="q${n}" data-n="${n}" value="${letter(i)}" ${value===letter(i)?'checked':''} ${review?'disabled':''}>
            <span>${letter(i)}. ${esc(opt)}</span></label>`).join(''):
            `<input type="text" autocomplete="off" aria-label="第 ${n+1} 题答案" data-n="${n}" maxlength="500" value="${esc(value)}" ${review?'readonly':''}>`;
          return `${passage}<section><h2><small>${n+1}.</small> ${esc(q.question)}</h2>
            ${response}${review?`<div class="mine-answer ${right?'mine-correct':''}"><strong>${right?'答对了':value.trim()?'答错了':'未作答'} · 答案 ${esc(q.answer)}</strong>
            ${q.explanation?`<p>${esc(q.explanation)}</p>`:''}
            ${media&&q.start!==null?button('seek','定位原声 · '+q.start+' 秒','quiet').replace('data-mine',`data-seconds="${q.start}" data-mine`):''}
            ${q.transcript?`<blockquote>${esc(q.transcript)}</blockquote>`:''}</div>`:''}</section>`;
        }).join('')}</div>
        ${state.order.length>2?button('top','回到顶部','quiet'):''}`);
      if(media)$('[data-audio]').append(media);
      if(problem)message('本次未能读出录音，仍可完成文字练习。');
      if(find('top'))find('top').onclick=()=>$('.personal').scrollIntoView({block:'start'});
      for(const btn of root.querySelectorAll('[data-seconds]'))btn.onclick=()=>{
        media.currentTime=Number(btn.dataset.seconds);
        media.play().catch(()=>message('请在播放器中按播放。'));
      };
      let failed=false;
      function write(next,redraw=false){
        // 每次写入带上一版编号。另一个标签先保存时，保留本页可见答案，明确提示冲突。
        if(failed)return;
        state={...state,...next,revision:state.revision+1};
        const snapshot=state;
        saveProgress(db,snapshot).then(()=>{
          if(redraw&&!signal.aborted&&snapshot===state){
            media?.pause();draw();$('.personal').scrollIntoView({block:'start'});
          }
        }).catch(e=>{
          failed=true;
          if(!signal.aborted){
            message('未保存。'+failure(e));
            $('[data-message]').scrollIntoView({block:'nearest'});
          }
        });
      }
      $('.mine-test').oninput=e=>{
        const input=e.target;
        if(!input.matches('[data-n]')||state.submitted||failed)return;
        write({answers:{...state.answers,[input.dataset.n]:input.value}});
        $('[data-counter]').textContent=`已答 ${count()} / ${state.order.length} 题`;
        $('[data-confirm]').hidden=true;
      };
      function confirmChange(text,perform){
        const el=$('[data-confirm]');
        el.hidden=false;el.innerHTML=esc(text)+button('no','取消','quiet')+button('yes','确认','primary');
        find('no').onclick=()=>el.hidden=true;
        find('yes').onclick=()=>{
          if(failed)return;
          root.querySelectorAll('input,button').forEach(btn=>btn.disabled=true);
          perform();
        };
      }
      if(review){
        const repeat=order=>write({order,answers:{},submitted:false},true);
        if(find('retry'))find('retry').onclick=()=>confirmChange('用错题和漏题重新开始本轮？',()=>repeat(missed));
        find('reset').onclick=()=>confirmChange('清空本轮作答，重新练习全部题目？',()=>repeat(questions.map((_,i)=>i)));
      }else find('submit').onclick=()=>confirmChange(count()===state.order.length?'确认交卷并查看解析？':
        `还有 ${state.order.length-count()} 题未答，仍要交卷？`,()=>write({submitted:true},true));
    }
    draw();
  }
  if(id)await study();else await overview();
}
