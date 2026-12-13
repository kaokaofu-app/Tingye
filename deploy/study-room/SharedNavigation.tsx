'use client'

import { useEffect, useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useTranslation } from 'react-i18next'
import { useShelves } from '@/components/sidebar/PageBar'
import { navigateTask, scopedUrl } from '@/lib/workspace-scope'
import { prepareRoomList } from '@/lib/room-list'
import { useAuthStatus } from '@/hooks/useAuthStatus'
import { useCapabilityAccess } from '@/components/access/CapabilityAccessContext'

const host = 'https://listen.kaokaofu.top'
// 共享状态只活在当前文档内。切换工作区和工具区会重挂 AppShell，不需要反复握手。
let connected = false
const prepared = new Map<string, number>()

export function useStandaloneSidebar() {
  const [show,setShow] = useState(false)
  useEffect(() => {
    if (window === parent) { setShow(true); return }
    if (connected) return
    // 未接入听页的嵌入页仍可用自己的侧栏。握手期间不挂载两套会话、主题和阅读索引。
    const timer=window.setTimeout(()=>setShow(!connected),500)
    const hide=()=>setShow(false)
    window.addEventListener('tingye:rail-connected',hide)
    return ()=>{ clearTimeout(timer); window.removeEventListener('tingye:rail-connected',hide) }
  },[])
  return show
}

// 两种路由布局切换时，旧 React 组件卸载与新组件就绪之间可能多收到一次点击。
// 只转交最近一次路径，等新组件按当前账号的实际菜单重新检查权限。
let queued:{href:string,time:number}|undefined
let accept:((href:string,prepare:boolean)=>void)|undefined
if(typeof window!=='undefined' && window!==parent){
  window.addEventListener('message',event=>{
    if(!connected || event.source!==parent || event.origin!==host)return
    const {type,href}=event.data??{}
    if(typeof href!=='string'||href.length>120)return
    if(type==='tingye:prepare'){accept?.(href,true);return}
    if(type!=='tingye:navigate')return
    if(accept)accept(href,false)
    else queued={href,time:Date.now()}
  })
}

// 只有听页确认提供公共导航时才收起本地侧栏。直接访问研习室仍用原来的导航。
export default function SharedNavigation() {
  const [shared, setShared] = useState(connected)
  useEffect(() => {
    if (window === parent) return
    const connect = (event: MessageEvent) => {
      if (event.source !== parent || event.origin !== host || event.data?.type !== 'tingye:shared-navigation') return
      connected = true
      document.documentElement.dataset.sharedNavigation = 'true'
      window.dispatchEvent(new Event('tingye:rail-connected'))
      setShared(true)
    }
    window.addEventListener('message', connect)
    if (!connected) parent.postMessage({type:'tingye:navigation-ready'}, host)
    return () => window.removeEventListener('message', connect)
  }, [])
  return shared ? <NavigationPublisher /> : null
}

function NavigationPublisher() {
  const {isGuest,loading:checking,statusAvailable}=useAuthStatus()
  const {hasLlm,loading}=useCapabilityAccess()
  const notes = Boolean(isGuest && (loading || !hasLlm))
  // 不给无模型的访客展示点开后只能要求管理员授权的快捷入口。
  const labels:Record<string,string>={'/chat':notes?'错因笔记':'研习对话','/notebooks':'我的笔记','/space/chat-history':'对话记录','/calendar':'日历','/kanban':'任务看板'}
  const groups = useShelves().map(section => ({
    label: section.label,
    pages: section.pages.filter(({href})=>!(isGuest && href==='/space/mcp'))
      .map(({href,label}) => ({href,label:labels[href] || label})),
  })).filter(group=>group.pages.length>0)
  const { t } = useTranslation()
  const profile={href:'/profile',label:'我的研习空间与退出'}
  // 无模型访客用听页的外观和讲题设置。原版工作区、资料和管理入口继续按正式账号权限提供。
  groups.push({label:notes?'访客空间':t('Settings'), pages:notes?[profile]:[
    profile,
    {href:'/settings', label:t('Settings')},
    {href:'/settings/workspace', label:t('Manage workspaces')},
  ]})
  const pathname = usePathname() || '/chat'
  const router = useRouter()
  // 只传可用功能和当前功能的公开路径，具体对话编号与内容留在研习室。
  const pages = groups.flatMap(group => group.pages)
  const current = pages.filter(page => pathname === page.href || pathname.startsWith(page.href + '/'))
    .sort((a,b) => b.href.length - a.href.length)[0]?.href || ''
  const snapshot = JSON.stringify({groups,current,notes})
  useEffect(() => {
    const nav = JSON.parse(snapshot) as {groups:typeof groups, current:string,notes:boolean}
    const allowed = new Set(nav.groups.flatMap(group => group.pages.map(page => page.href)))
    // 先确认真实身份再发菜单，避免切页时瞬间显示其他角色的入口。
    if (checking || !statusAvailable) return
    const prepare = (href:string) => {
      if (!allowed.has(href) || href===current ||
          !['/chat','/space/chat-history','/notebooks','/calendar'].includes(href)) return
      const net=(navigator as Navigator & {connection?:{saveData?:boolean,effectiveType?:string}}).connection
      if (net?.saveData || net?.effectiveType?.includes('2g') || document.hidden) return
      const url=scopedUrl(href)
      const now=Date.now()
      if (now-(prepared.get(url)??0)<30000) return
      if(prepared.size>=16)prepared.clear()
      prepared.set(url,now)
      // 仅预热路由代码。鼠标经过时绝不拉取笔记、会话和模型结果。
      router.prefetch(url)
    }
    const go = (href:string,preload:boolean) => {
      if (!allowed.has(href)) return
      if(preload){prepare(href);return}
      // 详情返回列表仍需导航。只在完整目标相同且没有进行中的跳转时复用现页。
      if (!moving && location.pathname===href && !location.hash &&
          [...new URLSearchParams(location.search).keys()].every(k=>k==='dt_workspace')) {
        parent.postMessage({type:'tingye:navigation', ...nav},host)
        return
      }
      moving = true
      prepareRoomList(href)
      navigateTask(href, router.push)
    }
    accept=go
    moving=false
    parent.postMessage({type:'tingye:navigation', ...nav}, host)
    const last=queued
    queued=undefined
    if(last && Date.now()-last.time<5000)go(last.href,false)
    const timers=['/chat',notes?'/calendar':'/space/chat-history','/notebooks']
      .filter(href=>href!==current && allowed.has(href))
      .map((href,i)=>window.setTimeout(()=>{if(!moving)prepare(href)},450+i*400))
    return () => {
      timers.forEach(timer=>window.clearTimeout(timer))
      if(accept===go)accept=undefined
    }
  }, [snapshot,router,checking,statusAvailable,current,notes])
  return null
}

let moving=false
