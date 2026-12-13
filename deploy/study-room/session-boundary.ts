// 身份切换后旧工作区必须退场，不能让上一位访客的草稿进入下一个账号。
let leaving = false
export const closingSession = () => leaving
let currentUser: string | null = null
// 仅用于同一文档内校验请求交接，不发送给父站，也不写入浏览器存储。
export const activeStudyUser = () => leaving ? null : currentUser
export function rememberStudyUser(id?: string) {
  currentUser=id || null
}

// 即使 localStorage 被浏览器禁用或已满，同源标签也能收到失效通知。不通过广播传递身份或笔记。
let updates: BroadcastChannel | undefined
export function notifyStudyTabs() {
  try { updates?.postMessage('session-changed') } catch { /* 原有 storage 通知仍保留。 */ }
}

export function protectOtherTabs() {
  try {
    if(typeof window==='undefined' || !window.BroadcastChannel)return
    updates ??= new BroadcastChannel('tingye-study-session')
    updates.onmessage=event=>{
      if(event.data==='session-changed')exitStudy()
    }
  } catch { /* 受限浏览器继续使用 storage 通知。 */ }
}

export function exitStudy() {
  if (leaving || typeof window === 'undefined') return
  leaving = true
  try {
    sessionStorage.removeItem('tingye.reviewDraft')
    for (let i=sessionStorage.length-1; i>=0; i--) {
      const key=sessionStorage.key(i)
      if (key?.startsWith('tingye.review.v1.')) sessionStorage.removeItem(key)
    }
  } catch { /* 隐私模式下仍需完成退出。 */ }
  document.documentElement.dataset.studyClosed='true'
  if (window.parent !== window) {
    window.parent.postMessage({type:'tingye:signed-out'},'https://listen.kaokaofu.top')
    // 与较旧的听页同用时也不能一直停在曾显示过私人资料的页面。
    window.setTimeout(()=>window.location.replace('/login'), 300)
  } else {
    window.location.replace('/login')
  }
}

export function protectStudyHistory() {
  if (typeof window==='undefined') return
  protectOtherTabs()
  // 返回缓存中的历史页时重新走服务器的身份判断，避免重绘旧账号的内容。
  window.addEventListener('pagehide',e=>{
    if(e.persisted)document.documentElement.dataset.studyClosed='true'
  })
  window.addEventListener('pageshow',async e=>{
    if(!e.persisted || leaving)return
    // 浏览器恢复旧历史时可能已退出或换人。此时直接 reload 会替旧页签再开一个访客空间。
    let active=false
    try {
      const res=await fetch('/api/auth/status',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(8000)})
      if(!res.ok)throw new Error('identity unavailable')
      const user=await res.json()
      active=Boolean(currentUser && user?.authenticated && user.user_id===currentUser)
    } catch {
      // 断网时页面保持遮挡，暂存草稿仍按原身份保留。让用户主动选择何时重新进入。
      window.location.replace('/login')
      return
    }
    if(leaving)return
    if(active)window.location.reload()
    else exitStudy()
  })
}
