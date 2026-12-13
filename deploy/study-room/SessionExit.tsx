"use client";

import { useId, useRef, useState } from 'react'
import { useAuthStatus } from '@/hooks/useAuthStatus'
import { logout } from '@/lib/auth'
import { exitStudy } from '@/lib/session-boundary'

// 普通用户可以重新登录，访客在退出后无法找回临时空间。两个出口共用这段确认逻辑。
export function useSessionExit() {
  const auth=useAuthStatus()
  const ref=useRef<HTMLDialogElement>(null)
  const heading=useId(), description=useId()
  const [pending,setPending]=useState(false)
  const [issue,setIssue]=useState('')
  const busy=useRef(false)
  const guest=auth.isGuest
  const show=()=>{
    if(!ref.current?.open && !busy.current){
      setIssue('')
      ref.current?.showModal()
    }
  }
  const submit=async()=>{
    if(busy.current || !auth.statusAvailable)return
    busy.current=true
    setPending(true)
    setIssue('')
    try {
      await logout()
      exitStudy()
    } catch {
      busy.current=false
      setIssue('暂时无法确认是否已退出。请检查网络后重试。')
      setPending(false)
    }
  }
  const dialog=(
    <dialog className="ty-exit" ref={ref} role="alertdialog" aria-labelledby={heading} aria-describedby={description}
      onCancel={event=>{if(pending)event.preventDefault()}}>
      <h2 id={heading}>{guest?'退出访客空间？':'退出研习室？'}</h2>
      <p id={description}>{guest
        ? '退出后，其他标签页也会退出，你将无法再访问这个访客空间。退出不会删除服务器上的笔记，请先下载重要内容。听页本机的做题记录会保留。'
        : '你可以重新登录研习室，听页的做题记录会保留。'}</p>
      {!auth.statusAvailable && !auth.loading && <p role="alert">身份暂时无法确认，请刷新页面后再试。</p>}
      {issue && <p role="alert">{issue}</p>}
      <div>
        <button type="button" disabled={pending} onClick={()=>ref.current?.close()}>取消</button>
        <button type="button" disabled={pending||!auth.statusAvailable} onClick={submit}>{pending?'正在退出…':issue?'重试退出':'确认退出'}</button>
      </div>
    </dialog>
  )
  return {dialog,show,guest,auth}
}
