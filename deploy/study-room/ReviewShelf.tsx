'use client'

import {useEffect,useMemo,useState,type ReactNode} from 'react'
import {useRouter} from 'next/navigation'
import {BookOpen,ChevronRight,Download,Folder,FolderPlus,Pencil,PenLine,Search,X} from 'lucide-react'
import {useAuthStatus} from '@/hooks/useAuthStatus'
import {useCapabilityAccess} from '@/components/access/CapabilityAccessContext'
import {bookName,downloadReviewText,listReviews,ReviewProblem} from '@/lib/review-notes'
import {activeWorkspaceId,navigateTask} from '@/lib/workspace-scope'
import {notebookRoute} from '@/lib/resource-routes'
import type {NotebookRecordItem,NotebookSummary} from '@/lib/notebook-api'

export function useReviewPrincipal(){
  const auth=useAuthStatus()
  const access=useCapabilityAccess()
  return auth.isGuest && !access.hasLlm && auth.userId ? auth.userId : null
}

type Props={
  principal:string
  notebooks:NotebookSummary[]
  banner:ReactNode
  onCreate:()=>void
  onEdit:(id:string)=>void
  onOpen:(id:string)=>void
}

const stamp=new Intl.DateTimeFormat('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})
const dateOf=(row:NotebookRecordItem)=>{
  const at=(row.created_at||0)*1000
  return at>0 && Number.isFinite(new Date(at).getTime())?stamp.format(at):''
}
const reasonOf=(row:NotebookRecordItem)=>typeof row.metadata?.reason==='string'?row.metadata.reason:''
const clean=(text:string)=>text.normalize('NFKC').trim().toLocaleLowerCase('en')
const PAGE=12

// 访客最常做的是找回上一题。直接显示复盘内容，另保留已有文件夹的管理、改名和导出路径。
export default function ReviewShelf({principal,notebooks,banner,onCreate,onEdit,onOpen}:Props){
  const router=useRouter()
  const [space]=useState(()=>({principal,workspace:activeWorkspaceId()}))
  const [limit,setLimit]=useState(PAGE)
  const [query,setQuery]=useState('')
  const [reason,setReason]=useState('')
  const [round,setRound]=useState(0)
  const [result,setResult]=useState<{key:string;rows:NotebookRecordItem[];error?:string}>()
  const book=notebooks.find(n=>n.name===bookName)
  const id=book?.id
  const key=JSON.stringify([id,book?.updated_at,book?.record_count,round])
  const broken=Boolean(book?.unreadable)
  useEffect(()=>{
    if(!id||broken)return
    const controller=new AbortController()
    listReviews(space,id,controller.signal).then(rows=>{
      if(!controller.signal.aborted)setResult({key,rows:rows.sort((a,b)=>(b.created_at||0)-(a.created_at||0))})
    }).catch(e=>{
      if(!controller.signal.aborted)setResult({key,rows:[],error:e instanceof ReviewProblem?e.message:'笔记暂时打不开，请检查连接后重试。'})
    })
    return ()=>controller.abort()
  },[id,broken,key,space])

  const current=result?.key===key?result:null
  const rows=current?.rows
  const loading=id&&!broken&&!current
  const issue=broken?'原笔记本暂时无法读取，请保留它并稍后再试。':current?.error
  // 检索只在当前浏览器执行，既不写 URL，也不把关键字交给模型。
  const index=useMemo(()=>rows?.map(row=>({row,tag:reasonOf(row),text:clean([row.title,row.output,reasonOf(row)].join(' '))}))||[],[rows])
  const tags=useMemo(()=>Array.from(new Set(index.map(i=>i.tag).filter(Boolean))),[index])
  const filter=tags.includes(reason)?reason:''
  const terms=clean(query).split(/\s+/).filter(Boolean)
  const matches=index.filter(i=>(!filter||i.tag===filter)&&terms.every(term=>i.text.includes(term)))
  const reset=()=>{setQuery('');setReason('');setLimit(PAGE)}
  const write=()=>navigateTask('/chat',router.push)
  const exportMatches=()=>{
    // 使用完整纯文本导出，不截掉还没有翻到的记录，也不包含用户、工作区标识和未保存草稿。
    const parts=matches.map(({row})=>[dateOf(row),row.output].filter(Boolean).join('\n\n'))
    if(parts.length)downloadReviewText(bookName+'-'+parts.length+'条',parts.join('\n\n————\n\n'))
  }

  return <div className="ty-shelf">
    <header className="ty-shelf-head">
      <h1>我的笔记</h1>
      {notebooks.length>0&&<button className="ty-write" type="button" onClick={write}><PenLine size={17} aria-hidden/>写复盘</button>}
    </header>
    {banner}
    {notebooks.length>0&&<section className="ty-folders" aria-label="笔记本">
      {notebooks.map(n=><div key={n.id} className="ty-folder">
        <button type="button" onClick={()=>onOpen(n.id)}>
          <Folder aria-hidden size={18}/>
          <span>{n.name}</span>
          <small>{n.unreadable?'读取异常':(n.record_count??0)+' 条'}</small>
        </button>
        <button type="button" aria-label={'编辑笔记本 '+n.name} onClick={()=>onEdit(n.id)}><Pencil size={15} aria-hidden/></button>
      </div>)}
      <button type="button" onClick={onCreate}><FolderPlus size={16} aria-hidden/>新建笔记本</button>
    </section>}
    {loading?<p role="status">正在读取复盘…</p>:issue?
      <p className="ty-issue" role="alert">{issue}{!broken&&<button type="button" onClick={()=>setRound(x=>x+1)}>重试</button>}</p>:
      !rows?.length?<section className="ty-shelf-empty">
        <BookOpen aria-hidden size={32} strokeWidth={1.5}/>
        <h2>还没有错因笔记</h2>
        <p>交卷后点「带到研习室」，就能对照原题写下错因。也可以先记一条自己的想法。</p>
        {!notebooks.length&&<button className="ty-write" type="button" onClick={write}><PenLine size={17} aria-hidden/>写第一条复盘</button>}
        {!notebooks.length&&<button type="button" onClick={onCreate}><FolderPlus size={16} aria-hidden/>新建笔记本</button>}
      </section>:<section aria-label="真题复盘">
        <div className="ty-shelf-tools">
          <label>
            <Search size={18} aria-hidden/>
            <input type="search" placeholder="搜题目、原句、错因" aria-label="搜索真题复盘" maxLength={120} value={query}
              onChange={e=>{setQuery(e.target.value);setLimit(PAGE)}}/>
          </label>
          <button type="button" onClick={exportMatches} disabled={!matches.length}>
            <Download size={17} aria-hidden/>导出 {matches.length} 条
          </button>
        </div>
        {tags.length>0&&<div className="ty-filters" role="group" aria-label="按错因筛选">
          {['',...tags].map(tag=><button type="button" key={tag} aria-pressed={filter===tag}
            onClick={()=>{setReason(tag===filter?'':tag);setLimit(PAGE)}}>{tag||'全部'}</button>)}
        </div>}
        <div className="ty-shelf-summary">
          <h2>真题复盘</h2>
          <span role="status">{matches.length} 条{filter||terms.length?'匹配':''}</span>
          {(filter||query)&&<button type="button" onClick={reset}><X size={15} aria-hidden/>清除筛选</button>}
        </div>
        {!matches.length?<p>没有匹配的复盘。可以换一个词，或清除筛选。</p>:
          <ul className="ty-rows">{matches.slice(0,limit).map(({row,tag})=><li key={row.id}>
            <button type="button" onClick={()=>navigateTask(notebookRoute(id,row.id),router.push)}>
              <span className="ty-shelf-meta">{tag&&<strong>{tag}</strong>}<span>{dateOf(row)}</span></span>
              <strong>{row.title||'复习笔记'}</strong>
              {row.summary&&row.summary!==row.title&&<span className="ty-shelf-line">{row.summary.replace(tag+' · ','')}</span>}
              <ChevronRight aria-hidden size={18}/>
            </button>
          </li>)}</ul>}
        {limit<matches.length&&<button className="ty-more" type="button" onClick={()=>setLimit(n=>n+PAGE)}>再看 {Math.min(PAGE,matches.length-limit)} 条</button>}
      </section>}
    {rows&&rows.length>0&&<p className="ty-shelf-help">搜索和导出仅包含「真题复盘」中的错因笔记。点击笔记本可查看全部内容。退出访客空间前，记得下载重要笔记。</p>}
  </div>
}
