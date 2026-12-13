"use client"

import {useEffect,useRef,useState} from 'react'
import {useRouter} from 'next/navigation'
import {BookOpen,ChevronDown,Download,FileText,PenLine,Save} from 'lucide-react'
import {activeWorkspaceId,navigateTask} from '@/lib/workspace-scope'
import {
  cacheNotes,downloadReview,freshNote,restoreNotes,ReviewProblem,saveReview,shortTitle,
  type Reflection,
} from '@/lib/review-notes'

const reasons=['漏听关键词','同义替换','定位偏差','句意理解','表达不准','其他']

export default function GuestReview({userId}:{userId:string}) {
  const router=useRouter()
  const [space]=useState(()=>({principal:userId,workspace:activeWorkspaceId()}))
  const [drafts,setDrafts]=useState<Reflection[]>([])
  const [editable,setEditable]=useState(false)
  const [cached,setCached]=useState(true)
  const [pending,setPending]=useState(false)
  const [message,setMessage]=useState('')
  const [error,setError]=useState('')
  const [saved,setSaved]=useState(false)
  const [entry,setEntry]=useState<Reflection|null>(null)
  const working=useRef(false)
  const initialized=useRef(false)
  const field=useRef<HTMLTextAreaElement>(null)

  useEffect(()=>{
    if(initialized.current)return
    initialized.current=true
    const {active,drafts,available}=restoreNotes(space)
    const rest=drafts.filter(note=>note.source!==active.source)
    const all=active.source || active.note || active.next || active.reason?[active,...rest]:rest
    setDrafts(all)
    setEntry(active)
    setEditable(available)
    setCached(available && cacheNotes(space,all))
  },[space])

  if(!entry)return <div aria-busy="true">正在打开笔记…</div>
  const change=(next:Reflection)=>{
    if(working.current)return
    setEntry(next)
    setSaved(false)
    setMessage('')
    setError('')
    const rest=drafts.filter(note=>note.source!==next.source)
    // 空白页是新建入口，不占用一份空草稿。
    const all=next.source || next.note || next.next || next.reason?[next,...rest]:rest
    setDrafts(all)
    setCached(editable && cacheNotes(space,all))
  }
  const submit=async()=>{
    if(working.current||saved||!entry.note.trim())return
    working.current=true
    setPending(true)
    setError('')
    setMessage('')
    try {
      const result=await saveReview(space,entry)
      setMessage(result)
      setSaved(true)
    } catch (e) {
      setError(e instanceof ReviewProblem?e.message:'暂时无法确认是否已保存。文字仍在，可以下载或重试。')
    } finally {
      working.current=false
      setPending(false)
    }
  }
  const otherDrafts=drafts.filter(d=>d.source!==entry.source)
  return (
    <section className="ty-review" aria-label="错因笔记" tabIndex={0}>
      <div className="ty-sheet">
        <div className="ty-mini">
          <span><PenLine aria-hidden size={17}/>访客研习</span>
          <button type="button" onClick={()=>navigateTask('/notebooks',router.push)}><BookOpen aria-hidden size={17}/>我的笔记</button>
        </div>
        <div className="ty-title">
          <h1>错因笔记</h1>
          {(entry.source || otherDrafts.length>0)&&(
            <label className="ty-picker">
              <span>切换草稿</span><ChevronDown size={15} aria-hidden/>
              <select aria-label="切换草稿" disabled={pending} value="" onChange={e=>{
                const value=e.currentTarget.value
                if(value)change(value==='new'?freshNote():otherDrafts[Number(value)])
              }}>
                <option value="">当前草稿</option>
                {entry.source&&!drafts.some(d=>!d.source)&&<option value="new">空白笔记</option>}
                {otherDrafts.map((d,i)=><option key={i} value={i}>{shortTitle(d)}</option>)}
              </select>
            </label>
          )}
        </div>
        {!entry.source && <p className="ty-sub">在交卷后的题目下选择「带到研习室」，就能对照作答和原文写笔记。也可以直接在这里写。</p>}
        <div className="ty-desk">
        {entry.source && (
          <details className="ty-material" key={entry.source} open={window.innerWidth>=970}>
            <summary><FileText size={18} aria-hidden/><span>{shortTitle(entry)}<small>原题与作答</small></span><ChevronDown aria-hidden size={16}/></summary>
            <div>{entry.source.split('\n').slice(1).join('\n').trim()}</div>
          </details>
        )}
        <div className="ty-writing">
        <fieldset disabled={pending}>
          <legend>容易错在哪儿</legend>
          <div className="ty-tags">{reasons.map(reason=>
            <button type="button" key={reason} aria-pressed={reason===entry.reason} onClick={()=>change({...entry,reason:reason===entry.reason?'':reason})}>{reason}</button>
          )}</div>
        </fieldset>
        <label htmlFor="ty-note">我的复盘</label>
        <textarea ref={field} id="ty-note" rows={4} value={entry.note} maxLength={12000} disabled={pending}
          placeholder="当时为什么这样选？是哪一句话改变了你的判断？"
          onChange={e=>change({...entry,note:e.currentTarget.value})}/>
        <label htmlFor="ty-next">下次怎么做 <small>选填</small></label>
        <textarea id="ty-next" rows={2} value={entry.next} maxLength={2000} disabled={pending}
          placeholder="写一个下次可以照做的方法" onChange={e=>change({...entry,next:e.currentTarget.value})}/>
        <div className="ty-save">
          <button type="button" className="ty-primary" disabled={pending||saved||!entry.note.trim()} onClick={submit}>
            <Save size={17} aria-hidden/>{pending?'保存中…':saved?'已保存':error?'重试保存':'保存笔记'}
          </button>
          <button type="button" disabled={!entry.note.trim()&&!entry.next.trim()&&!entry.source} onClick={()=>downloadReview(entry)}>
            <Download size={17} aria-hidden/>下载文本
          </button>
          {saved&&!entry.source && <button type="button" onClick={()=>{change(freshNote());field.current?.focus()}}>再记一条</button>}
        </div>
        {error&&<p className="ty-issue" role="alert">{error}</p>}
        {!cached&&<p className="ty-issue" role="alert">这个标签页无法暂存草稿，离开前请下载或保存笔记。</p>}
        <p className="ty-sub" role="status">{message?message+'。':cached?'草稿只暂存在当前标签页。':''}访客空间从创建起最多可访问 30 天。退出或清除 Cookie 后无法找回，请下载重要笔记。</p>
        <p className="ty-sub">访客笔记不调用模型。需要 AI 讲题时，可返回听页，在题目下方点「问 AI」。</p>
        </div>
        </div>
      </div>
    </section>
  )
}
