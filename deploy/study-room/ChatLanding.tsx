"use client"

import dynamic from 'next/dynamic'
import {useAuthStatus} from '@/hooks/useAuthStatus'
import {useCapabilityAccess} from '@/components/access/CapabilityAccessContext'
import GuestReview from '@/features/chat/components/GuestReview'

const ChatWorkspace=dynamic(()=>import('@/features/chat/components/ChatWorkspace'),{
  loading:()=> <div aria-busy="true">正在准备对话…</div>
})

export default function ChatPage(){
  const auth=useAuthStatus()
  const access=useCapabilityAccess()
  if(auth.loading || (auth.isGuest && access.loading))return <div aria-busy="true">正在确认研习空间…</div>
  if(!auth.statusAvailable || (auth.enabled && !auth.authenticated) || (auth.isGuest && !auth.userId)){
    return <div className="ty-auth-failure" role="alert">暂时无法确认研习身份。<button onClick={()=>location.reload()}>重试</button></div>
  }
  // 只有真实账号获得模型使用权才加载发送工具。访客也能立即完成一次有记录的复盘。
  if(auth.userId && auth.isGuest && !access.hasLlm)return <GuestReview key={auth.userId} userId={auth.userId}/>
  return <ChatWorkspace/>
}
