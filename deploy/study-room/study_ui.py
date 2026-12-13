"""固定版本的访客笔记、退出确认和身份隔离补丁。所有替换必须能重复执行。"""
from pathlib import Path
import shutil

HERE=Path(__file__).resolve().parent


def install_navigation_performance(web,replace):
    """嵌入与独立访问共用原有页面；由适配层重放，避免改动供应商仓库后无法重建。"""
    shutil.copyfile(HERE/'room-list.ts',web/'lib/room-list.ts')
    shell=web/'components/layout/AppShell.tsx'
    # 兼容已经应用过早期预览的工作树。保留会话运行时的未读标记，只跳过隐藏的列表与渲染。
    if '<StandaloneSidebar>' in shell.read_text('utf8'):
        shell.write_text(shell.read_text('utf8').replace('import { StandaloneSidebar } from "./SharedNavigation";\n','')
                         .replace('<StandaloneSidebar>{sidebar}</StandaloneSidebar>','{sidebar}'),encoding='utf8',newline='\n')
    for name in ('UtilitySidebar','WorkspaceSidebar'):
        page=web/'components/sidebar'/f'{name}.tsx'
        replace(page,'import { subscribeSessionChanges } from "@/lib/session-events";',
                'import { subscribeSessionChanges } from "@/lib/session-events";\nimport { useStandaloneSidebar } from "@/components/layout/SharedNavigation";')
        replace(page,'  const hasLoadedSessionsRef = useRef(false);',
                '  const hasLoadedSessionsRef = useRef(false);\n  const ownSidebar = useStandaloneSidebar();')
        replace(page,'  const refreshSessions = useCallback(async () => {',
                '  const refreshSessions = useCallback(async () => {\n    if (!ownSidebar) return;')
        replace(page,'      setLoadingSessions(false);\n    }\n  }, []);',
                '      setLoadingSessions(false);\n    }\n  }, [ownSidebar]);')
        replace(page,'  return (\n    <LayoutSidebarShell','  if (!ownSidebar) return null;\n  return (\n    <LayoutSidebarShell')
    library=web/'components/notebook/useNotebookLibrary.ts'
    replace(library,'"use client";','"use client";\nimport { takeNotebooks } from "@/lib/room-list";')
    replace(library,'const next = await listNotebooks();','const next = await (takeNotebooks() ?? listNotebooks());')
    history=web/'components/space/ChatHistorySection.tsx'
    replace(history,'"use client";','"use client";\nimport { takeSessions, takeTopics, takeCollections } from "@/lib/room-list";')
    replace(history,'        listAllSessions({ force }),','        takeSessions() ?? listAllSessions({ force }),')
    replace(history,'        fetchMasteryTopicIndex().catch','        (takeTopics() ?? fetchMasteryTopicIndex()).catch')
    replace(history,'        fetchReadingCollectionIndex().catch','        (takeCollections() ?? fetchReadingCollectionIndex()).catch')


def install(web,replace):
    install_navigation_performance(web,replace)
    # 访客看不到上游的工作区和对话管理入口，说明文字应与能执行的任务一致。
    board=web/'features/tasks/components/KanbanBoard.tsx'
    replace(board,"import { useTaskBlocks } from '@/features/calendar/store/calendar-store'",
        """import { useTaskBlocks } from '@/features/calendar/store/calendar-store'
import { useAuthStatus } from '@/hooks/useAuthStatus'""")
    replace(board,"export default function KanbanBoard() {",
        """export default function KanbanBoard() {
  const { isGuest } = useAuthStatus()""")
    replace(board,"{t('kanban.footer')}",
        """{isGuest ? '任务保存在当前访客的研习室。完成后可归档，再从归档中恢复。' : t('kanban.footer')}""")
    # 月视图用相同的行高计算布局与可见条数。只在 CSS 放大按钮会盖住下一条日程。
    calendar=web/'features/calendar/components'
    replace(calendar/'MonthView.tsx',"const LANE = 21","const LANE = 46")
    replace(calendar/'MonthView.tsx',"const HEAD = 28","const HEAD = 32")
    replace(calendar/'TimeGrid.tsx',"const LANE = 22","const LANE = 47")
    event=calendar/'EventEditor.tsx'
    replace(event,"""const calendarColor = calendars.find(c => c.id === calendarId)?.color ?? CALENDAR_COLORS[0]""",
        """const calendarColor = calendars.find(c => c.id === calendarId)?.color ?? CALENDAR_COLORS[0]
  const customColors = CALENDAR_COLORS.filter(c => c !== calendarColor)
  const colorNames = ['蓝色','绿色','橙色','红色','紫色','玫红色','青色','金色','灰色']""")
    replace(event,"""<div className="dt-cal-colors" role="radiogroup" aria-label={t('Event color')}>""",
        """<div className="dt-cal-colors" role="radiogroup" aria-label={t('Event color')}
              onKeyDown={event => {
                const delta = ['ArrowLeft','ArrowUp'].includes(event.key) ? -1 :
                  ['ArrowRight','ArrowDown'].includes(event.key) ? 1 : 0
                if (!delta) return
                event.preventDefault()
                event.stopPropagation()
                const items = Array.from(event.currentTarget.querySelectorAll('button'))
                const i = items.indexOf(event.target as HTMLButtonElement)
                const chosen = items[(i + delta + items.length) % items.length]
                chosen?.focus()
                chosen?.click()
              }}>""")
    replace(event,'aria-checked={!draft.color}',"""aria-checked={!draft.color || !customColors.includes(draft.color)}
                tabIndex={!draft.color || !customColors.includes(draft.color) ? 0 : -1}""")
    replace(event,"CALENDAR_COLORS.filter(c => c !== calendarColor).map(c => (","customColors.map(c => (")
    replace(event,'aria-label={c}',"""aria-label={colorNames[CALENDAR_COLORS.indexOf(c)] ?? c}
                  tabIndex={draft.color === c ? 0 : -1}""")
    # 小屏日历只显示加号，必须给读屏软件保留“新建日程”这个名字。
    replace(web/'features/calendar/components/CalendarPage.tsx',
      '        className="dt-cal-primary dt-cal-new"',
      """        className="dt-cal-primary dt-cal-new"
        aria-label={t('New event')}""")
    # 静态许可证可以不登录阅读。仅开放这几项，不放宽任意无后缀路径。
    replace(web/'lib/proxy-policy.ts','    pathname === HANDOFF_PATH ||','''    pathname === HANDOFF_PATH ||
    ["/legal/LICENSE","/legal/NOTICE","/legal/THIRD_PARTY_NOTICES.md"].includes(pathname) ||''')
    for source, target in {
        "session-boundary.ts":"lib/session-boundary.ts",
        "SessionExit.tsx":"components/auth/SessionExit.tsx",
        "GuestReview.tsx":"features/chat/components/GuestReview.tsx",
        "ReviewReading.tsx":"components/notebook/ReviewReading.tsx",
        "ReviewShelf.tsx":"components/notebook/ReviewShelf.tsx",
        "client-pdf-path.cjs":"scripts/tingye-client-pdf.cjs",
        "review-notes.ts":"lib/review-notes.ts",
    }.items():
        shutil.copyfile(HERE/source,web/target)
    # 共享侧栏和房间内的面包屑下拉必须使用同一份列表，避免重新出现第二套入口。
    bar=web/'components/sidebar/PageBar.tsx'
    replace(bar,"import { useAuthStatus } from '@/hooks/useAuthStatus'",
        """import { useAuthStatus } from '@/hooks/useAuthStatus'
import { useCapabilityAccess } from '@/components/access/CapabilityAccessContext'""")
    replace(bar,'  const { learningPolicy } = useAuthStatus()',"""  const { learningPolicy, isGuest } = useAuthStatus()
  const access = useCapabilityAccess()""")
    replace(bar,'  return pageSections({','  const shelves = pageSections({')
    replace(bar,"""    isAvailable,
  })
}""","""    isAvailable,
  })
  if(!isGuest || (!access.loading && access.hasLlm))return shelves
  const studyPages:Record<string,string>={
    '/chat':'错因笔记','/notebooks':'我的笔记','/calendar':'日历','/kanban':'任务看板',
  }
  return shelves.map(shelf=>({...shelf,pages:shelf.pages
    .filter(page=>Object.hasOwn(studyPages,page.href))
    .map(page=>({...page,label:studyPages[page.href]}))})).filter(shelf=>shelf.pages.length>0)
}""")
    page=web/"app/(workspace)/chat/page.tsx"
    old=page.read_text(encoding="utf-8")
    # 若上游改变了入口组件，需要人工合并，防止覆盖新业务逻辑。
    if 'return <ChatWorkspace />;' not in old and 'function ChatPage()' not in old:
        raise ValueError('需要检查新版本的研习室入口')
    shutil.copyfile(HERE/"ChatLanding.tsx",page)
    # 浏览器预览只需要 ExcelJS 的浏览器发行版，避免在 Web 服务中多打入 Node 解压、文件系统依赖。
    replace(web/'next.config.js','      ...config.resolve.alias,','''      ...config.resolve.alias,
      "exceljs$": path.resolve(__dirname, "node_modules/exceljs/dist/exceljs.min.js"),''')
    replace(web/'next.config.js','  webpack: (config) => {','  webpack: (config, {isServer}) => {')
    replace(web/'next.config.js','    config.resolve.alias = {',r'''    if (!isServer) config.module.rules.push({
      test: /pdfjs-dist[/\\]legacy[/\\]build[/\\]pdf\.mjs$/,
      enforce: "pre",
      use: path.resolve(__dirname,"scripts/tingye-client-pdf.cjs"),
    });
    config.resolve.alias = {''')
    # 无模型访客阅读笔记时不订阅未显示的任务看板。进入看板或日历时再建立同步。
    tasks=web/'components/tasks/TaskBoardRuntime.tsx'
    replace(tasks,"import { startTaskBoardSync } from '@/lib/task-board-store'", """import { startTaskBoardSync } from '@/lib/task-board-store'
import { useAuthStatus } from '@/hooks/useAuthStatus'
import { usePathname } from 'next/navigation'
import { useCapabilityAccess } from '@/components/access/CapabilityAccessContext'""")
    # 只有需要显示实时任务的两页才让无模型访客维持同步连接，离开时由 effect 清理。
    if "access.hasLlm || path!=='/chat'" in tasks.read_text('utf8'):
        replace(tasks,"access.hasLlm || path!=='/chat'","access.hasLlm || path==='/calendar' || path==='/kanban'")
    replace(tasks,'  useEffect(startTaskBoardSync, [])',"""  const auth=useAuthStatus()
  const access=useCapabilityAccess()
  const path=usePathname()
  const active=!auth.loading && auth.statusAvailable &&
    (!auth.enabled || auth.authenticated) &&
    (!auth.isGuest || !access.loading && (access.hasLlm || path==='/calendar' || path==='/kanban'))
  useEffect(()=>active ? startTaskBoardSync() : undefined,[active])""")
    shell=web/"components/layout/AppShell.tsx"
    replace(shell,'import { ModelGoPromoCard } from "@/components/sidebar/ModelGoPromoCard";',
            '// 听页不展示外部供应商的营销弹窗，模型服务仍由账号授权。')
    replace(shell,'        <ModelGoPromoCard />','        {/* 研习中不插入第三方推广。 */}')
    replace(shell,'            {pageBar}', '            <div className="ty-page-bar" style={{display:"contents"}}>{pageBar}</div>')
    replace(shell,'<Link href={homeHref} className="flex items-center gap-1.5">',
            '<Link href={homeHref} prefetch={false} className="flex items-center gap-1.5">')
    # 公开的 /settings/ui 返回的是部署语言。听页中采用中文起点，仍保留本浏览器主动选择的语言。
    context=web/"context/AppShellContext.tsx"
    if 'if(window.parent!==window && !hadLanguageAtStart){' in context.read_text(encoding='utf8'):
        replace(context,'if(window.parent!==window && !hadLanguageAtStart){','if(!hadLanguageAtStart){')
    replace(context,'        if (!isAppLanguage(payload.language)) return;', '''        if (!isAppLanguage(payload.language)) return;
        if(!hadLanguageAtStart){
          payload.language='zh';
          payload.response_language='zh';
        }
        if (!isAppLanguage(payload.language)) return;''')
    auth=web/"lib/auth.ts"
    if 'from "./session-boundary"' not in auth.read_text(encoding='utf8'):
        replace(auth,'import { browserStorage } from "@/shared/storage";','''import { browserStorage } from "@/shared/storage";
import { exitStudy, protectStudyHistory } from "./session-boundary";''')
    replace(auth,'import { exitStudy, protectStudyHistory } from "./session-boundary";',
        'import { exitStudy, protectStudyHistory, rememberStudyUser, notifyStudyTabs, protectOtherTabs } from "./session-boundary";')
    replace(auth,'function broadcastAuthBoundary(): void {','''export function broadcastAuthBoundary(): void {
  protectOtherTabs();
  notifyStudyTabs();''')
    replace(auth,'        updateRecoveryPrincipal(status);','''        rememberStudyUser(status?.user_id);
        updateRecoveryPrincipal(status);''')
    # 登录交接未走普通 login()，同样必须通知旧页签，避免继续显示前一位同学的笔记。
    handoff=web/'app/handoff/page.tsx'
    replace(handoff,'import { KeyRound } from "lucide-react";','''import { KeyRound } from "lucide-react";
import { broadcastAuthBoundary, invalidateAuthStatusCache } from "@/lib/auth";''')
    replace(handoff,'''        await completeSessionHandoff(ticket);
        router.replace(next);''','''        await completeSessionHandoff(ticket);
        invalidateAuthStatusCache();
        broadcastAuthBoundary();
        // 使用新文档重新核验身份，不复用交接前的工作区和暂存题目。
        try { sessionStorage.removeItem("tingye.reviewDraft"); } catch {}
        window.location.replace(next);''')
    replace(handoff,'import { useRouter, useSearchParams } from "next/navigation";',
        'import { useSearchParams } from "next/navigation";')
    replace(handoff,'  const router = useRouter();','  // 交接成功后整页替换。')
    replace(handoff,'    [next, router],','    [next],')
    replace(auth,'''  boundaryListenerInstalled = true;''','''  boundaryListenerInstalled = true;
  protectStudyHistory();''')
    replace(auth,'''    if (event.key !== AUTH_BOUNDARY_KEY) return;
    invalidateAuthStatusCache();
    void fetchAuthStatus();''','''    if (event.key !== AUTH_BOUNDARY_KEY) return;
    // 清除旧 React 树，避免退出后另一个标签页仍展示之前的笔记。
    invalidateAuthStatusCache();
    exitStudy();''')
    replace(auth,'''export async function logout(): Promise<void> {
  invalidateAuthStatusCache();
  try {
    await apiFetch(apiUrl("/api/auth/logout"), {
      method: "POST",
    });
  } catch {
    // Ignore — we'll redirect regardless
  } finally {
    invalidateAuthStatusCache();
    broadcastAuthBoundary();
  }
}''','''export async function logout(): Promise<void> {
  // 原来无论网络结果都跳转（Ignore — we'll redirect regardless），会让人误以为已退出。
  const res=await apiFetch(apiUrl("/api/auth/logout"), {
    method:"POST", skipAuthRedirect:true, redirect:"error", signal:AbortSignal.timeout(12000)
  });
  if(!res.ok) throw new Error("无法确认退出");
  invalidateAuthStatusCache();
  broadcastAuthBoundary();
}''')
    # 访客身份由服务确认，兼容独立旧服务对访客用户名的保留格式。
    replace(auth,'  is_admin?: boolean;', '  is_admin?: boolean;\n  tingye_guest?: boolean;')
    replace(auth,'        const status: AuthStatus = await res.json();','''        const status: AuthStatus = await res.json();
        status.tingye_guest = res.headers.get('x-tingye-guest')==='1' ||
          (status.role==='user' && /^访客-[a-f0-9]{16}$/.test(status.username || ''));''')
    hook=web/"hooks/useAuthStatus.ts"
    replace(hook,'    isGuest: status?.role === "user" && /^访客-[a-f0-9]{16}$/.test(status.username ?? ""),',
            '    isGuest: Boolean(status?.tingye_guest),')

    profile=web/"app/(utility)/profile/page.tsx"
    replace(web/"components/UserAvatar.tsx",'      aria-label={isAdmin ?', '      role="img"\n      aria-label={isAdmin ?')
    # 站内错题使用原始纯文本读回，避免在通用 Markdown 渲染中压成一段或重复一遍题面。
    console=web/'components/notebook/NotebookConsole.tsx'
    replace(console,'import { notebookRoute } from "@/lib/resource-routes";','''import { notebookRoute } from "@/lib/resource-routes";
import ReviewShelf, { useReviewPrincipal } from "./ReviewShelf";''')
    replace(console,'  const peeks = useCollectionPeeks(notebooks);','''  const visitor = useReviewPrincipal();
  const peeks = useCollectionPeeks(visitor ? [] : notebooks);''')
    replace(console,'''      <PageHeader
        title={t("Notebooks")}''','''      {visitor ? <ReviewShelf key={visitor} principal={visitor}
        notebooks={notebooks} banner={banner} onCreate={() => setCreating(true)}
        onEdit={setEditingId} onOpen={onOpen} /> : <>
      <PageHeader
        title={t("Notebooks")}''')
    replace(console,'''      </nav>
      {creating && (''','''      </nav>
      </>}
      {creating && (''')
    row=web/'components/notebook/NotebookRecordRow.tsx'
    replace(row,'{record.summary && <p className="dt-fav-record-lead">',
            '{record.metadata?.origin!=="tingye-review" && record.summary && <p className="dt-fav-record-lead">')
    replace(row,'{record.type !== "chat" && record.user_query && (',
            '{record.metadata?.origin!=="tingye-review" && record.type !== "chat" && record.user_query && (')
    favorite=web/'components/notebook/NotebookFavoriteContent.tsx'
    replace(favorite,"import dynamic from 'next/dynamic'","import dynamic from 'next/dynamic'\nimport ReviewReading from './ReviewReading'")
    replace(favorite,"  const kind = favoriteKind(type, metadata)",
            """  if(metadata?.origin==='tingye-review')return <ReviewReading output={markdown} />
  const kind = favoriteKind(type, metadata)""")
    replace(profile,'<PageHeader title={t("My profile")} description={t("View your account and personalize your avatar")} />',
            '<PageHeader title={guest?"我的研习空间":t("My profile")} description={guest?"访客空间通过本浏览器访问，保存的研习笔记存放在服务器。":t("View your account and personalize your avatar")} />')
    replace(profile,'                      {profile.username}', '                      {guest?"访客空间":profile.username}')
    replace(profile,'{isAdmin ? t("Administrator") : t(accountRoleLabelKey(profile.role))}',
            '{guest?"访客":isAdmin ? t("Administrator") : t(accountRoleLabelKey(profile.role))}')
    replace(profile,'{t("Joined")}: {joined}', '{guest?"创建于":t("Joined")} {joined}')
    replace(profile,'import { fetchAuthStatus, logout } from "@/lib/auth";','''import { fetchAuthStatus } from "@/lib/auth";
import { useSessionExit } from "@/components/auth/SessionExit";''')
    replace(profile,'''  const handleSignOut = useCallback(async () => {
    await logout();
    router.replace("/login");
  }, [router]);''','''  const {show:handleSignOut,dialog:confirmExit,guest,auth}=useSessionExit();''')
    replace(profile,'{profile.can_change_password && profile.must_change_password && (',
            '{auth.statusAvailable && !guest && profile.can_change_password && profile.must_change_password && (')
    replace(profile,'{profile.can_change_password && <div','{auth.statusAvailable && !guest && profile.can_change_password && <div')
    replace(profile,'            {/* Sign out card */}', '            {/* Sign out card */}\n            {confirmExit}')
    message='{guest?"退出或清除浏览器数据后，无法再次访问这个访客空间。请先下载重要笔记。":t("End your session on this device")}'
    legacy='{guest?"访客空间只在本浏览器保留。退出前请下载重要笔记。":t("End your session on this device")}'
    replace(profile,legacy if legacy in profile.read_text(encoding="utf8") else '{t("End your session on this device")}',message)
    replace(profile,'onClick={() => void handleSignOut()}','onClick={handleSignOut} data-study-exit')
    replace(profile,'            href="/"', '            href="/chat" prefetch={false}')
    replace(profile,'''              <Link
                href="/session-handoff"''','''              {auth.statusAvailable && !guest && <Link
                href="/session-handoff"''')
    replace(profile,'''                {t("Public device sign-in")}
              </Link>''','''                {t("Public device sign-in")}
              </Link>}''')
    replace(profile,'''                {t("Sign out")}
              </button>
            </div>''','''                {t("Sign out")}
              </button>
            </div>
            <p className="ty-legal">
              <a href="/legal/DEPENDENCIES.txt" target="_blank" rel="noopener noreferrer">开源许可与源码</a>
              <a href="/legal/tingye.txt" target="_blank" rel="noopener noreferrer">版本与改动</a>
            </p>''')
    # 身份尚未确定或已退出时不能重新请求工作区，尤其避免刚退出又自动进入。
    replace(web/"hooks/useChatWorkspaces.ts",'''    async function refresh() {
      const request = ++latestRequest;''','''    async function refresh() {
      if (!owner) return;
      const request = ++latestRequest;''')

    logout=web/"components/auth/LogoutButton.tsx"
    replace(logout,'import { useRouter } from "next/navigation";','import { useSessionExit } from "./SessionExit";')
    replace(logout,'''import { logout } from "@/lib/auth";
import { useAuthStatus } from "@/hooks/useAuthStatus";''','// 访客和已注册账号都沿用同一个退出确认入口。')
    replace(logout,'''  const router = useRouter();
  const { t } = useTranslation();
  const { enabled } = useAuthStatus();

  if (!enabled) return null;

  async function handleLogout() {
    await logout();
    router.replace("/login");
  }''','''  const {t}=useTranslation();
  const {auth,show:handleLogout,dialog}=useSessionExit();
  if(!auth.enabled)return null;''')
    replace(logout,'      <Tooltip label={t("Sign out")} side="top">','      <>{dialog}<Tooltip label={t("Sign out")} side="top">')
    replace(logout,'      </Tooltip>', '      </Tooltip></>')
    replace(logout,'  return (\n    <button', '  return (\n    <>{dialog}<button')
    replace(logout,'    </button>\n  );', '    </button></>\n  );')

    oauth=web/"components/settings/CodexOAuthCard.tsx"
    replace(oauth,'import Button from "@/components/ui/Button";','''import Button from "@/components/ui/Button";
import { useAuthStatus } from "@/hooks/useAuthStatus";''')
    replace(oauth,'  const [status, setStatus] = useState<CodexOAuthStatus | null>(null);','''  const [status, setStatus] = useState<CodexOAuthStatus | null>(null);
  const identity=useAuthStatus();
  const mayLink=identity.statusAvailable && !identity.isGuest;''')
    replace(oauth,'          {remoteAccess && remoteGuidance && (','          {mayLink && remoteAccess && remoteGuidance && (')
    replace(oauth,'            {!connected && !polling && (','''            {identity.isGuest && <p className="text-sm">访客空间不支持绑定个人订阅。已有连接可以解除。</p>}
            {mayLink && !connected && !polling && (''')
    replace(oauth,'{polling && !(remoteAccess && remoteGuidance) && (','{polling && !(mayLink && remoteAccess && remoteGuidance) && (')
