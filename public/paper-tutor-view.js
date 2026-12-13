import {draftLimit, excerptLimit} from './paper-tutor.mjs';

export function paperTutorView(item) {
  const reading=item.reading;
  const api={paperId:item.id,part:item.part};
  if(reading)Object.assign(api,{number:item.number,selected:item.selected});
  const reference=item.hasReference?'本套收录的配套参考会一并发送。':'本套尚未录入此题的配套参考。AI 给出的示例会单独说明。';
  return {
    kind:'paper', api, reading, draft:item.draft, attached:false, indexes:reading?.indexes.slice() || [],
    heading:reading?item.title+' · 第 '+item.number+' 题':item.title,
    detail:reading?reading.question.stem:'',
    scope:reading?'会发送这道题、你的选项、同版答案和下方原文。':'会发送这一题的题面。'+reference,
    placeholder:reading?'例如：我选的答案和原文哪里对不上？':item.part==='writing'?'例如：这题适合怎么开头？':'例如：这一句里的动词怎么选？',
    busy:reading?'正在对照本题选项和原文…':'正在按本题要求整理讲解…',
    followup:'',response:''
  };
}

export function paperTutorFields(target, escape) {
  if(target.kind!=='paper')return '';
  const reading=target.reading;
  if(reading){
    if(!reading.choose)return '<details class="option-details"><summary>查看随题原文</summary>'+reading.excerpts.map(e=>'<p><strong>'+escape(e.label)+'</strong></p><p lang="en">'+escape(e.text)+'</p>').join('')+'</details>';
    const parts=reading.excerpts.map((e,i)=>'<p><label><input type="checkbox" data-excerpt="'+i+'" '+(target.indexes.includes(i)?'checked':'')+'> <strong>'+escape(e.label)+'</strong> <span lang="en">'+escape(e.text)+'</span></label></p>').join('');
    return '<details class="option-details"><summary>选择随题原文 <span id="excerpt-count"></span></summary><p class="dialog-copy">已按题干和答案的用词推荐。可改选一至三段。</p>'+parts+'</details>';
  }
  return '<p><label><input type="checkbox" id="attach-draft" '+(target.attached?'checked':'')+'> 附上我的本题草稿，请 AI 点评</label></p>'+
    '<label class="field" id="draft-field" '+(target.attached?'':'hidden')+'>将要发送的草稿<textarea id="paper-draft" rows="4" spellcheck="true" lang="en" placeholder="在这里粘贴或编辑本题的草稿">'+escape(target.draft)+'</textarea><small id="draft-count"></small></label>';
}

export function readPaperTutorFields(target, form) {
  if(target.kind!=='paper')return;
  if(target.reading?.choose){
    target.indexes=Array.from(form.querySelectorAll('[data-excerpt]:checked'),box=>Number(box.dataset.excerpt));
  }else if(!target.reading){
    target.attached=form.querySelector('#attach-draft').checked;
    target.draft=form.querySelector('#paper-draft').value;
  }
}

export function validPaperTutorFields(target, form) {
  if(target.kind!=='paper')return true;
  if(target.reading?.choose){
    const count=target.indexes.length;
    form.querySelector('#excerpt-count').textContent='（已选 '+count+' / '+excerptLimit+' 段）';
    return count>0 && count<=excerptLimit;
  }
  if(!target.reading){
    form.querySelector('#draft-field').hidden=!target.attached;
    form.querySelector('#draft-count').textContent=target.draft.length+' / '+draftLimit+' 字符。本框的编辑只用于这次提问。';
    return !target.attached || (Boolean(target.draft.trim()) && target.draft.length<=draftLimit);
  }
  return true;
}

export function paperTutorBody(target) {
  const body={...target.api,followup:target.followup.trim()};
  if(target.reading?.choose)body.excerpts=target.indexes.slice();
  if(target.attached)body.draft=target.draft.trim();
  return body;
}
