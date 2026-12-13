import {paperTutorFields,paperTutorBody,readPaperTutorFields,validPaperTutorFields} from './paper-tutor-view.js';
import {createExplanations,withPrevious,questionsFor} from './explanation-memory.mjs';
import {escapeHtml as esc} from './html.js';
import {accessContext} from './phone.js';

const $=id=>document.getElementById(id);
const history=createExplanations();
let request=null;

export function resetCoach() { request?.abort(); history.clear(); }
export function stopCoach() { request?.abort(); request=null; }
export function rememberAIForm(target) {
  const form=$('ask-form');
  if(!target||!form)return;
  target.followup=$('followup').value;
  readPaperTutorFields(target,form);
}

export function openCoach({target,device,credentials,openModal,button,icon,current,refresh}) {
  const mobile=device.access==='phone';
  const questions=questionsFor(target);
  // 手机的授权可由另一端随时撤回，不在两次打开的面板之间共享回答。
  if(mobile)history.clear();
  openModal('ai','AI 讲题',`<p class="coach-topic"><strong>${esc(target.heading)}</strong>${target.detail?' · '+esc(target.detail):''}</p>
    <div id="ai-answer" hidden><div class="coach-caption"><span id="ai-usage" role="status"></span>
      <button type="button" id="copy-explanation" class="quiet">复制讲解</button></div>
      <strong id="ai-label"></strong><div id="ai-response" tabindex="0" role="region" aria-label="本题讲解"></div></div>
    <div id="coach-evidence" hidden></div>
    <div id="ai-working" hidden><p role="status">${esc(target.busy)}</p><button class="quiet" type="button" id="ai-stop">停止等待</button></div>
    <form id="ask-form">
      ${paperTutorFields(target,esc)}
      <div class="coach-questions">${questions.map(([label],i)=>'<button type="button" data-suggestion="'+i+'">'+label+'</button>').join('')}</div>
      <label class="field"><span>你想弄懂什么？</span><textarea id="followup" maxlength="600" rows="2" placeholder="${esc(target.placeholder)}">${esc(target.followup)}</textarea></label>
      <label id="ai-attach" hidden><input type="checkbox" id="ai-previous"> 追问时附上本题上次问答（回答前 1,200 字符）</label>
      <p class="dialog-copy" id="ai-scope"></p>
      <p id="ai-guidance" role="status"></p>
      <div class="dialog-actions">${button('ai-settings',mobile?'手机授权':credentials().key?'更改设置':'填写 API Key','sliders','quiet')}<button type="submit" class="primary" id="send-ai">${icon('spark')}<span id="send-ai-label">发送提问</span></button></div>
    </form>`);
  const form=$('ask-form'), working=$('ai-working'),answer=$('ai-answer'),prev=$('ai-previous');
  const valid=()=>form.isConnected && current();
  let last,shown;
  const responseText=$('ai-response'),copy=$('copy-explanation');
  copy.onclick=async()=>{
    if(!valid()||!shown)return;
    const item=shown;
    try{
      await navigator.clipboard.writeText([target.heading,target.detail,item.question,item.text].filter(Boolean).join('\n\n'));
      if(shown===item)copy.textContent='已复制';
    }catch{
      if(!valid()||shown!==item)return;
      const range=document.createRange();range.selectNodeContents(responseText);
      const selection=window.getSelection();selection?.removeAllRanges();selection?.addRange(range);
      copy.textContent='已选中，请手动复制';
    }
  };

  function display(item,cached=false) {
    answer.dataset.state='ready';
    answer.hidden=false;
    // 每次输入追问都会触发 update。同一回答保留滚动位置、选区和已经排好的段落。
    if(shown!==item){
      shown=item;copy.hidden=false;copy.textContent='复制讲解';
      responseText.classList.remove('coach-formatted');
      responseText.textContent=item.text;
      responseText.scrollTop=0;
      if(/(^|\n)\s*(?:[-*#>]|\d+\.)\s|\*\*|__|\x60/.test(item.text)){
        import('./coach-format.js').then(m=>{
          if(valid()&&shown===item)m.formatExplanation(responseText,item.text);
        }).catch(()=>{/* 离线或格式不完整时仍保留原始回答。 */});
      }
    }
    $('ai-label').textContent=item.question||'讲解本题';
    $('ai-usage').textContent=[
      cached?'本页已保存，无新增调用':'本页最近一次讲解',
      item.tokens?'用量 '+item.tokens.toLocaleString()+' tokens':'',
      item.truncated?'达到长度上限，回答未完':''
    ].filter(Boolean).join(' · ');
  }
  function update() {
    if(!valid())return;
    const provider=(mobile?device.aiProvider:credentials().provider)==='deepseek'?'DeepSeek':'OpenAI';
    $('ai-scope').textContent=target.scope+(mobile&&!device.aiAvailable?' 手机讲题尚未授权或额度已用完，请在电脑的「手机连接」查看。':' 提交给 '+provider+'。'+(mobile?' 手机授权剩余 '+device.aiRemaining+' 次。':''));
    const allowed=validPaperTutorFields(target,form);
    const body=paperTutorBody(target);
    const match=history.last(body);
    if(last!==match || !body.followup)prev.checked=false;
    last=match;
    $('ai-attach').hidden=!last;
    prev.disabled=!last || !body.followup || Boolean(request);
    const cached=history.find(prev.checked?withPrevious(body,last):body);
    const ready=device.aiAvailable && (mobile||Boolean(credentials().key));
    $('send-ai').disabled=Boolean(request)||!ready||!allowed;
    $('send-ai-label').textContent=cached?'查看已有讲解':'发送提问';
    $('ai-guidance').textContent=!allowed?'请检查原文选择或随题草稿。':
      !mobile&&device.aiAvailable===false?'此站点暂未启用 AI 讲题。':
      !ready?(mobile?'本次手机授权不可用。':'先填写 API Key，密钥只在当前页面使用。'):
      cached?'可直接查看已有回答，不再调用模型。':'按所选服务计费。请核对原文，避免填写个人信息。';
    if(!request && answer.dataset.state!=='error') {
      if(last)display(last);
      else answer.hidden=true;
    }
  }

  form.oninput=()=>{rememberAIForm(target);update();};
  form.onclick=e=>{
    const suggestion=e.target.closest('[data-suggestion]');
    if(!suggestion)return;
    $('followup').value=questions[Number(suggestion.dataset.suggestion)][1];
    $('followup').focus(); form.oninput();
  };
  $('ai-stop').onclick=()=>request?.abort();
  update();

  form.onsubmit=async event=>{
    event.preventDefault();
    if(!valid() || !device.aiAvailable || (!mobile&&!credentials().key) || request)return;
    rememberAIForm(target);
    if(!validPaperTutorFields(target,form))return;
    const body=withPrevious(paperTutorBody(target),prev.checked?last:null);
    const cached=history.find(body);
    if(cached){display(cached,true);$('ai-response').focus();return;}
    const token = request = new AbortController();
    working.hidden=false;answer.hidden=true;
    working.setAttribute('aria-busy','true');
    for(const control of form.elements)control.disabled=true;
    $('ai-stop').focus();
    let timedOut=false;
    const deadline=setTimeout(()=>{timedOut=true;token.abort();},55000);
    try {
      // 一次显式提交只发一次请求。网络错误或模型超时都不自动重试。
      const response = await fetch('/api/explain',{method:'POST',headers:{'Content-Type':'application/json'},signal:token.signal,redirect:'error',cache:'no-store',body:JSON.stringify({
        ...(mobile?{}:credentials()),...body
      })});
      const data = await response.json();
      if(!response.ok || typeof data.text!=='string' || !data.text.trim()) throw new Error(typeof data.error==='string'?data.error:'讲题请求未完成，请重试。');
      if(!valid()||token.signal.aborted||request!==token)return;
      display(history.save(body,data));
      $('followup').value=''; target.followup=''; prev.checked=false;
    } catch (error) {
      if(!valid()||request!==token)return;
      answer.hidden=false;
      answer.dataset.state='error';
      shown=undefined;copy.hidden=true;responseText.classList.remove('coach-formatted');
      $('ai-usage').textContent='未自动重试';
      $('ai-label').textContent='';
      $('ai-response').textContent=token.signal.aborted?
        (timedOut?'等待超时。':'已停止等待。')+'服务商已受理的请求仍可能产生用量。':
        error instanceof TypeError||error instanceof SyntaxError?'暂时无法取得讲解，请检查连接后重试。':error.message;
    } finally {
      clearTimeout(deadline);
      if(valid() && request===token) {
        working.hidden=true;working.removeAttribute('aria-busy');
        for(const control of form.elements)control.disabled=false;
        if(mobile)device={...device,aiAvailable:false};
        request=null;
        update();
        if(!answer.hidden)$('ai-response').focus();
        if(mobile){
          const fresh=await accessContext();
          if(valid()&&fresh.access==='phone'){
            device=fresh; refresh(fresh);update();
          }
        }
      }
      if(request===token)request=null;
    }
  };
}
