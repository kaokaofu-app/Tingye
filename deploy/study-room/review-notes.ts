import { apiFetch, apiUrl } from '@/lib/api'
import type {NotebookDetail,NotebookRecordItem,NotebookSummary} from '@/lib/notebook-api'
import {activeWorkspaceId} from '@/lib/workspace-scope'
import {closingSession} from '@/lib/session-boundary'

export type Reflection = {source:string; reason:string; note:string; next:string}
export type Space = {principal:string; workspace:string}
export const freshNote = (source=''):Reflection=>({source,reason:'',note:'',next:''})
export const bookName='真题复盘'
export const shortTitle=(note:Reflection)=>Array.from((note.source || note.note.trim()).split('\n')[0].trim()).slice(0,72).join('') || '复习笔记'

export function reviewText(entry:Reflection) {
  return [entry.source, entry.reason && '易错点 · '+entry.reason,
    '我的复盘\n'+entry.note.trim(), entry.next.trim() && '下次做题\n'+entry.next.trim()].filter(Boolean).join('\n\n')
}

function draftKey(space:Space) {
  return 'tingye.review.v1.'+JSON.stringify([space.principal,space.workspace])
}
function isEntry(value:Reflection) {
  return Boolean(value && ['source','reason','note','next'].every(key=>typeof value[key as keyof Reflection]==='string'))
}

// 每个题目单独保留一份草稿。换题不合并原文，也不把未保存的笔记发送到服务器。
export function restoreNotes(space:Space) {
  const key=draftKey(space)
  let drafts:Reflection[]=[], available=true, incoming=''
  try {
    incoming=sessionStorage.getItem('tingye.reviewDraft')?.trim().slice(0,4500) || ''
    const parsed:unknown=JSON.parse(sessionStorage.getItem(key)||'[]')
    if(Array.isArray(parsed)&&parsed.every(isEntry))drafts=parsed
    else available=false
  } catch {available=false}
  if(!incoming) {
    const hash=new URLSearchParams(location.hash.slice(1))
    incoming=hash.get('context')?.trim().slice(0,4500)||''
    if(incoming)history.replaceState(history.state,'',location.pathname+location.search)
  }
  const active=incoming ? drafts.find(d=>d.source===incoming)||freshNote(incoming) : drafts[0]||freshNote()
  return {active,drafts,available,incoming}
}
export function cacheNotes(space:Space,notes:Reflection[]) {
  if(closingSession())return false
  try {
    sessionStorage.setItem(draftKey(space),JSON.stringify(notes))
    sessionStorage.removeItem('tingye.reviewDraft')
    return true
  } catch {return false}
}

export class ReviewProblem extends Error {}
async function call<T>(space:Space,path:string,body?:unknown,signal?:AbortSignal):Promise<T> {
  if(closingSession()||activeWorkspaceId()!==space.workspace)throw new ReviewProblem('研习空间已切换，请先下载笔记再刷新。')
  const response=await apiFetch(apiUrl('/api/notebooks'+path),{
    method:body?'POST':'GET', cache:'no-store', skipAuthRedirect:true,
    headers:{'X-Tingye-Principal':space.principal,...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,
    signal:signal && typeof AbortSignal.any==='function'?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000),
  })
  if([401,403,409].includes(response.status))throw new ReviewProblem('研习身份已变化，请先下载笔记再重新进入。')
  if([413,429].includes(response.status))throw new ReviewProblem('暂时无法写入更多内容，请先下载笔记，稍后再试。')
  if(response.status===507)throw new ReviewProblem('研习室存储空间不足。请先下载这份笔记，稍后再试。')
  if(!response.ok)throw new Error('Notebook request unavailable')
  const data=await response.json()
  if(closingSession()||activeWorkspaceId()!==space.workspace)throw new ReviewProblem('研习空间已切换，请刷新后再查看。')
  return data
}

// 只读取当前用户的复盘本。其他文件夹按需打开，避免收藏夹一多就同时拉取全部正文。
export async function listReviews(space:Space,id:string,signal:AbortSignal){
  const book=await call<NotebookDetail>(space,'/'+encodeURIComponent(id),undefined,signal)
  if(!book||book.id!==id||!Array.isArray(book.records))throw new ReviewProblem('暂时无法读取复盘本。')
  return book.records.filter(r=>r?.metadata?.origin==='tingye-review' &&
    typeof r.output==='string' && typeof r.id==='string')
}

async function storeNote(space:Space,entry:Reflection) {
  const {notebooks}=await call<{notebooks:NotebookSummary[]}>(space,'')
  let book=notebooks.find(row=>row.name===bookName)
  if(book?.unreadable)throw new ReviewProblem('原笔记本暂时无法读取。为保护记录，请先下载这份笔记。')
  if(!book){
    const result=await call<{notebook:NotebookSummary}>(space,'',{name:bookName,color:'#34786e',icon:'book',description:'听页的错因和下次做题的方法'})
    book=result.notebook
  }
  if(!book?.id)throw new Error('Notebook missing')
  const detail=await call<NotebookDetail>(space,'/'+encodeURIComponent(book.id))
  const output=reviewText(entry)
  // 后端可能已经保存，但回包丢失。重试时核对原题和笔记全文，避免生成两条。
  if(detail.records.some(r=>r.metadata?.origin==='tingye-review' && r.output===output))return '这条笔记已保存在「真题复盘」'
  const result=await call<{success:boolean;record:NotebookRecordItem;added_to_notebooks:string[]}>(space,'/actions/add-record',{
    notebook_ids:[book.id],record_type:'question',title:shortTitle(entry),
    // 显式给出人工摘要，保存笔记不依赖模型，也不触发摘要计费。
    summary:[entry.reason,entry.note.trim()].filter(Boolean).join(' · ').slice(0,160),
    user_query:entry.source||shortTitle(entry),output,
    metadata:{origin:'tingye-review',ui_language:'zh',reason:entry.reason},
  })
  if(!result.success||!result.record?.id||!result.added_to_notebooks?.includes(book.id))throw new Error('Notebook write unconfirmed')
  return '已保存到「真题复盘」'
}

export function saveReview(space:Space,entry:Reflection) {
  const task=()=>storeNote(space,entry)
  // 访客打开两个窗口时复用同一本笔记，首次建本和首次写入按用户串行执行。
  return navigator.locks?navigator.locks.request(draftKey(space),task):task()
}

export function downloadReview(entry:Reflection) {
  downloadReviewText(shortTitle(entry),reviewText(entry))
}

export function downloadReviewText(title:string,content:string) {
  const url=URL.createObjectURL(new Blob(['\uFEFF'+content],{type:'text/plain;charset=utf-8'}))
  const link=document.createElement('a')
  link.href=url
  link.download='听页-'+Array.from(title).slice(0,64).join('').replace(/[\\\/:"*?<>|\u0000-\u001f]/g,'-')+'.txt'
  link.click()
  setTimeout(()=>URL.revokeObjectURL(url),30000)
}
