import {createContext,useContext} from 'react';
import type {Desk} from './local-paper';
import type {DraftPart,usePaperSession} from '@/components/practice/use-paper-session';
import {studyRoomEnabled, studyRoomUrl, listeningContext, paperContext} from '../../public/study-room.js';
import {memory} from '../../public/paper-attempt.js';
import {writingGuide,writingCount} from '../../public/writing-guide.mjs';
type PaperModel=Pick<ReturnType<typeof usePaperSession>,'answers'|'drafts'|'issues'|'changeDraft'|'resolveDraft'|'blocked'>&{
  desk:Desk;graded:boolean;
};
export const PaperContext=createContext<PaperModel|null>(null);
export function usePaperContext(){
  const model=useContext(PaperContext);
  if(!model)throw Error('试卷未加载');
  return model;
}
export function ReviewTools({no,part}:{no?:number,part:string}){
  const {desk,graded,answers,drafts,blocked}=usePaperContext();
  if(!graded||blocked)return null;
  const selected=answers[String(no)] || '';
  // 研习室只接收本站考后入口。回听依赖核对过的原声，音频暂缺时仍可带题面研习。
  const tutor=part==='listening'&&!desk.recording?undefined:desk.link(part,no,part==='listening'?'evidence':'ai');
  const context=!studyRoomEnabled ? '' : part==='listening' && desk.recording && no
    ? listeningContext(desk.recording,no-1,selected,desk.meta.title)
    : paperContext(desk.paper,desk.meta.title,part,no,selected,drafts[part]);
  return <div className="review-tools">
    {(part==='writing'||part==='translation')&&(desk.paper[part]?.answerPage||desk.paper[part]?.answerHeading)&&
      <a href={desk.link(part,undefined,'example')}>{part==='writing'?'查看范文':'对照译文'}</a>}
    {(part==='writing'||part==='translation')&&<a href={desk.link(part,undefined,'revise')}>修订与对照</a>}
    {part==='listening'
      ? tutor && <a href={tutor}>听原句 · 精听订正</a>
      : <a href={tutor}>问 AI {no?'这道题':part==='writing'?'写作':'翻译'}</a>}
    {studyRoomEnabled && <a href={studyRoomUrl(context)} data-study-tutor-href={tutor}
      data-study-part={tutor?part:undefined}>带到研习室</a>}
  </div>;
}
export function WrittenDraft({part}:{part:DraftPart}){
  const {desk,graded,drafts,changeDraft,issues,resolveDraft,blocked}=usePaperContext();
  const issue=issues[part],conflict=issue==='conflict';
  const guide=part==='writing'?writingGuide(desk.paper.writing.prompt):null;
  return <div className="draft-editor">
    {part==='writing'&&desk.paper.writing.correction&&drafts[part]&&<small className="text-muted">{desk.paper.writing.correction}</small>}
    <textarea className="written-draft" id={'draft-'+part} lang="en" aria-label={part==='writing'?'我的作文':'我的译文'}
      placeholder="在这里输入英文…" value={drafts[part]} readOnly={graded||blocked}
      autoCapitalize="off" autoCorrect="off" spellCheck={false}
      onChange={e=>changeDraft(part,e.target.value)}/>
    <div className="draft-details">
      <small>{writingCount(drafts[part],guide)}</small>
      {!graded&&<small>{blocked||issue?'未保存':drafts[part]?'已存到本机':'自动保存到本机'}</small>}
    </div>
    {issue&&!blocked&&<div className="draft-recovery">
      <p>{conflict?'另一窗口也编辑了这段文字，先核对两份内容。':'空间不足或浏览器禁止写入。复制草稿后再重试，避免丢失。'}</p>
      {conflict&&<blockquote>{memory(desk.attempt.draftKey(part))||'另一窗口已清空该草稿'}</blockquote>}
      <button type="button" onClick={()=>resolveDraft(part,true)}>{conflict?'保留我的版本':'重试保存'}</button>
      {conflict&&<button type="button" onClick={()=>resolveDraft(part,false)}>使用另一窗口的版本</button>}
    </div>}
    <ReviewTools part={part}/>
  </div>;
}
