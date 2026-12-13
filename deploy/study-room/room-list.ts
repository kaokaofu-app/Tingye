import { activeWorkspaceId } from './workspace-scope'
import { activeStudyUser } from './session-boundary'
import { listNotebooks } from './notebook-api'
import { listAllSessions } from './session-api'
import { fetchMasteryTopicIndex } from './learning-api'
import { fetchReadingCollectionIndex } from './reading-workspace-api'

// 仅转交这次点击启动的读请求。不能用上次加载的旧列表替代本次访问，特别是删除或换号之后。
function handoff<T>(load:()=>Promise<T>) {
  let item:{user:string,scope:string,expires:number,promise:Promise<T>} | undefined
  return {
    clear(){item=undefined},
    start(user:string,scope:string){
      const promise=load()
      const next={user,scope,promise,expires:Date.now()+4000}
      item=next
      // 用户可能在页面挂载前已切到其他菜单。失败时由目标页原有的错误和重试机制接手。
      void promise.catch(()=>{if(item===next)item=undefined})
      window.setTimeout(()=>{if(item===next)item=undefined},4000)
    },
    take() {
      const next=item
      item=undefined
      if(!next || next.user!==activeStudyUser() || next.scope!==activeWorkspaceId() ||
        Date.now()>=next.expires)return undefined
      return next.promise
    }
  }
}

const notebooks=handoff(listNotebooks)
const sessions=handoff(()=>listAllSessions({force:true}))
const topics=handoff(()=>fetchMasteryTopicIndex())
const collections=handoff(()=>fetchReadingCollectionIndex())

export function prepareRoomList(path:string){
  for(const slot of [notebooks,sessions,topics,collections])slot.clear()
  const user=activeStudyUser()
  if(!user || location.pathname===path)return
  const scope=activeWorkspaceId()
  if(path==='/notebooks')notebooks.start(user,scope)
  if(path==='/space/chat-history'){
    sessions.start(user,scope)
    topics.start(user,scope)
    collections.start(user,scope)
  }
}

export const takeNotebooks=notebooks.take
export const takeSessions=sessions.take
export const takeTopics=topics.take
export const takeCollections=collections.take
