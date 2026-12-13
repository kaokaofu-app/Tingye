"""将固定版本上游的 Web 工作台适配为听页研习室，重复执行结果相同。"""
import argparse
import json
import itertools
import re
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
# 独立构建用 python -I 屏蔽用户模块和工作目录。修改第一个上游文件前先确认配套脚本齐全。
sys.path.insert(0, str(HERE))
from study_ui import install
from collect_licenses import collect

NAME = "听页研习室"


def replace(path, old, new):
    text = path.read_text(encoding="utf-8")
    if new in text:
        return
    if text.count(old) != 1:
        raise ValueError(f"上游文件已变化，请检查 {path}: {old[:50]}")
    path.write_text(text.replace(old, new), encoding="utf-8", newline="\n")


def brand_label(text):
    # 只改读者看到的文字，保留源码地址、命令行、文件路径及格式变量。
    return re.sub(r"(?<![A-Za-z0-9_./:@-])DeepTutor(?![A-Za-z0-9_./-])", NAME, text)


def localize(root):
    web = root / "web"
    for path in (root / "LICENSE", root / "THIRD_PARTY_NOTICES.md", web / "package.json"):
        if not path.is_file():
            raise ValueError(f"上游源码不完整: {path}")
    assets = HERE / "assets"
    public = web / "public"
    for asset, names in {
        "mark.png": ["brand/black-logo.png", "brand/color-logo.png", "logo.png", "logo-ver2.png", "logo_black.png"],
        "word.png": ["brand/black-word.png", "brand/color-word.png"],
        "full.png": ["brand/black-full.png", "brand/color-full.png"],
        "16.png": ["brand/favicon-16x16.png", "favicon-16x16.png"],
        "32.png": ["brand/favicon-32x32.png", "favicon-32x32.png"],
        "180.png": ["brand/apple-touch-icon.png"],
    }.items():
        for name in names:
            shutil.copyfile(assets / asset, public / name)

    legal = public / "legal"
    legal.mkdir(exist_ok=True)
    for name in ("LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md"):
        if (root / name).exists():
            shutil.copyfile(root / name, legal / name)
    (legal / "tingye.txt").write_text(
        "听页研习室基于 HKUDS/DeepTutor v1.7.5。\nhttps://github.com/HKUDS/DeepTutor\n"
        "本发行版修改了品牌、中文默认设置、界面文案及四六级题目草稿交接。\nApache License 2.0 见 LICENSE，第三方声明见 THIRD_PARTY_NOTICES.md。\n", encoding="utf-8", newline="\n")

    for path in (web / "locales").glob("*/*.json"):
        raw = path.read_text(encoding="utf-8")
        data = json.loads(raw)
        for key, value in data.items():
            if isinstance(value, str):
                data[key] = brand_label(value)
        if path.parent.name == "zh" and path.name == "app.json":
            data.update({
                "What would you like to learn?": "今天想弄懂哪道题？",
                "Morning — let's learn something.": "从一道错题开始吧。",
                "Afternoon — what's on your mind?": "今天想练听力，还是读懂一篇文章？",
                "Evening — what shall we explore?": "今晚一起弄懂哪道题？",
                "Burning the midnight oil?": "睡前再弄懂一道题吧。",
                "DeepTutor · Agent-Native Learning": "听页 · 大学英语四六级",
            })
        if data != json.loads(raw):
            path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")

    # 已有账号显式设置的界面和回复语言优先，修改的都是新用户默认值。
    cfg = root / "deeptutor/services/settings/interface_settings.py"
    replace(cfg, '"language": "en",', '"language": "zh",')
    replace(cfg, '"response_language": "en",', '"response_language": "zh",')
    replace(web / "i18n/languages.ts", 'if (typeof value !== "string") return "en";', 'if (typeof value !== "string") return "zh";')
    replace(web / "context/AppShellContext.tsx", 'useState<AppLanguage>("en")', 'useState<AppLanguage>("zh")')
    layout = web / "app/layout.tsx"
    layout_text = layout.read_text(encoding="utf-8")
    if 'from "next/font/google"' in layout_text:
        start = layout_text.index("// Geist matches")
        end = layout_text.index("export const viewport", start)
        layout_text = layout_text[:start] + layout_text[end:]
        layout_text = layout_text.replace('import { Geist, Lora } from "next/font/google";\n', "")
        layout_text = layout_text.replace('className={`${fontSans.variable} ${fontSerif.variable}`}', 'className="tingye-workspace"')
        layout.write_text(layout_text, encoding="utf-8", newline="\n")
    replace(web / "app/globals.css", "@tailwind utilities;", """@tailwind utilities;

/* 直接使用设备字库，构建服务器与学生浏览器均无需请求外部字体。 */
.tingye-workspace {
  --font-sans: "Segoe UI", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif;
  --font-serif: Georgia, "Songti SC", "STSong", "SimSun", serif;
}""")
    replace(layout, 'title: "DeepTutor"', f'title: "{NAME}"')
    replace(layout, 'description: "Agent-native intelligent learning companion"', 'description: "听页四六级研习室，结合真题订正、阅读和写译练习。"')
    replace(layout, 'lang="en"', 'lang="zh-CN"')
    folders = ("app", "components", "features", "context", "i18n", "lib", "shared")
    for path in itertools.chain.from_iterable((web / folder).rglob("*.tsx") for folder in folders):
        # 项目本身可以放在名为 vendor 或 tests 的目录，只有 Web 源码内的同名目录需要跳过。
        if any(piece in ("node_modules", ".next", "tests", "vendor") for piece in path.relative_to(web).parts):
            continue
        text = path.read_text(encoding="utf-8")
        edited = re.sub(r'((?:alt|aria-label)=)"DeepTutor"', r'\1"听页研习室"', text)
        edited = re.sub(r'(?m)^(\s*)DeepTutor(\s*)$', r'\1听页研习室\2', edited)
        if edited != text:
            path.write_text(edited, encoding="utf-8", newline="\n")

    install_guest_navigation(web)
    install_guest_drafts(web)
    # 样式放在两个布局的样式之后。两站复制同一份色板，无需浏览器跨域请求。
    shutil.copyfile(HERE.parents[1] / "public/notebook-palette.css", web / "app/notebook-palette.css")
    shutil.copyfile(HERE / "notebook-study.css", web / "app/notebook-study.css")
    # 内嵌时由听页控制外观，独立访问继续使用研习室自己的偏好。
    shutil.copyfile(HERE / "embedded.js", public / "tingye-embedded.js")
    shutil.copyfile(HERE / "SharedNavigation.tsx", web / "components/layout/SharedNavigation.tsx")
    replace(web / "components/sidebar/PageBar.tsx", "function useShelves() {", "export function useShelves() {")
    shell = web / "components/layout/AppShell.tsx"
    replace(shell, 'import { Menu } from "lucide-react";', 'import { Menu } from "lucide-react";\nimport SharedNavigation from "./SharedNavigation";')
    replace(shell, '<div data-desktop-shell className="flex h-dvh overflow-hidden">', '<div data-desktop-shell className="flex h-dvh overflow-hidden">\n        <SharedNavigation />')
    replace(shell, '<div className="flex h-11 shrink-0 items-center gap-1 border-b', '<div data-study-mobile-nav className="flex h-11 shrink-0 items-center gap-1 border-b')
    replace(layout, "<ThemeScript />", '<ThemeScript />\n        <script defer src="/tingye-embedded.js" />')
    replace(web / "next.config.js", "const nextConfig = {", """const nextConfig = {
  async headers() {
    return [{source: "/:path*", headers: [
      {key: "Content-Security-Policy", value: "frame-ancestors https://listen.kaokaofu.top"}
    ]}];
  },""")
    replace(layout, 'import "@/features/ui-layout/modern/modern.css";',
            'import "@/features/ui-layout/modern/modern.css";\nimport "./notebook-palette.css";\nimport "./notebook-study.css";')

    # 首次进入登录页时也接收 fragment，避免登录/注册重定向把错题丢掉。
    theme = web / "components/ThemeScript.tsx"
    replace(theme, "    (function() {", """    (function() {
      try {
        const hash = new URLSearchParams(window.location.hash.slice(1));
        const incoming = hash.get('context');
        if (incoming && incoming.trim()) {
          sessionStorage.setItem('tingye.reviewDraft', incoming.slice(0, 12000));
          hash.delete('context');
          history.replaceState(history.state, '', location.pathname + location.search + (hash.size ? '#' + hash : ''));
        }
      } catch {}""")

    # 等真实对话输入框挂载后才消费草稿。不调发送接口，不写服务器。
    composer = web / "components/chat/home/ChatComposer.tsx"
    replace(composer, "    if (!prefillInputRef) return;", """    if (!prefillInputRef) return;
    try {
      const incoming = sessionStorage.getItem("tingye.reviewDraft");
      if (incoming && inputHandleRef.current) {
        inputHandleRef.current.setValue(incoming);
        sessionStorage.removeItem("tingye.reviewDraft");
      }
    } catch {}""")

    chat = web / "features/chat/components/ChatWorkspace.tsx"
    replace(web / "features/chat/trace/TracePresentation.tsx",
            'agentName?.trim() || "DeepTutor"', 'agentName?.trim() || "听页研习室"')
    replace(web / "components/chat/home/AnswerModeMenu.tsx",
            'matches("DeepTutor")', 'matches("听页研习室")')
    sample = web / "app/(workspace)/co-writer/sampleTemplate.ts"
    # 写作台的示例也是用户可见内容，初始文稿换成可直接使用的四六级练习页。
    sample.write_text("""export const CO_WRITER_SAMPLE_TEMPLATE = `# 我的四六级写作练习

## 原题要求

粘贴题目，圈出需要回应的问题、文体和字数要求。

## 我的英文草稿

先独立写出一段英文，保留最初的用词和句式。

## 修改记录

| 原句 | 修改后 | 我为什么这样改 |
| --- | --- | --- |
| | | |

## 下次写作再试一次

挑一句最值得记住的表达，换个校园生活场景再写一句。
`;
""", encoding="utf-8", newline="\n")
    replace(chat, '{t(welcomeGreeting)}\n                    </h1>', '''{t(welcomeGreeting)}
                      <span className="mt-3 block font-sans text-sm font-normal leading-relaxed tracking-normal text-[var(--muted-foreground)]">
                        带上真题、作答和原文，找出错因，再做一道同类题。
                        <a href="https://listen.kaokaofu.top/" className="ml-2 underline underline-offset-4">返回听页</a>
                      </span>
                    </h1>''')
    replace(chat, 'className="flex w-full flex-1 min-h-0 items-end justify-center overflow-hidden pb-14 animate-fade-in px-6"',
            'className="study-welcome-wrap flex w-full flex-1 min-h-0 items-end justify-center overflow-hidden pb-14 animate-fade-in px-6"')
    replace(chat, 'className="w-full max-w-[960px] flex items-center justify-center gap-4"',
            'className="study-welcome w-full max-w-[960px] flex items-center justify-center gap-4"')
    replace(chat, '{t(welcomeGreeting)}\n                      <span',
            '<span className="study-room-name">听页研习室</span>\n                      {t(welcomeGreeting)}\n                      <span')
    install(web, replace)
    # 干净检出可先做汉化。npm ci 完成后再次执行，交付前必须核对安装树中的实际声明。
    if (web / "node_modules").is_dir():
        collect(web)
    print("听页研习室：标识、中文默认值、备考引导与错题草稿已应用。")


def install_guest_navigation(web):
    proxy = web / "proxy.ts"
    replace(proxy, 'import { parseAuthEnabled } from "./lib/api";', '''import { parseAuthEnabled } from "./lib/api";
import { normalizeInternalReturnPath } from "./shared/auth/return-url";''')
    # 同时支持干净源码和上一轮已适配的工作树。仅首次添加完整导航，再逐项升级行为。
    if 'function redirectToGuest(' not in proxy.read_text(encoding='utf-8'):
        replace(proxy, '// Redirect to the login page, preserving the intended destination in `next`.',
            '''const GUEST_ENABLED = process.env.TINGYE_GUEST_ENABLED === "true";

// 管理入口仍使用账号。只把工作区页面交给访客引导，不改动 API 的鉴权。
function canEnterAsGuest(path: string): boolean {
  return !/^\\/(?:admin|api|ws|files|login|register|handoff)(?:[/?#]|$)/.test(path);
}

function redirectToGuest(req: NextRequest, path: string): NextResponse {
  const target = req.nextUrl.clone();
  target.pathname = "/api/auth/guest-access";
  target.search = "";
  target.searchParams.set("next", path);
  const response = NextResponse.redirect(target);
  response.headers.set("Cache-Control", "no-store");
  return response;
}

// Redirect to the login page, preserving the intended destination in `next`.''')
    if 'pathname === LOGIN_PATH)' not in proxy.read_text(encoding='utf-8'):
        replace(proxy, '  if (!AUTH_ENABLED || isAuthExempt(pathname)) {', '''  // 会话超时后，客户端可能带 next 回到登录页。原来的 /login 仍可供账号主动登录。
  if (AUTH_ENABLED && GUEST_ENABLED && req.method === "GET" && pathname === LOGIN_PATH) {
    const next = req.nextUrl.searchParams.get("next");
    const path = normalizeInternalReturnPath(next, "/chat");
    if (next && canEnterAsGuest(path)) return redirectToGuest(req, path);
  }
  if (!AUTH_ENABLED || isAuthExempt(pathname)) {''')
    replace(proxy, '    if (next && canEnterAsGuest(path)) return redirectToGuest(req, path);',
        '''    // 退出后晚到的 401、正式账号超时都必须留在登录页，不能替同学新建空白空间。
    if (next && req.cookies.has("__Host-tingye_visitor") && canEnterAsGuest(path)) return redirectToGuest(req, path);''')
    replace(proxy, '  target.searchParams.set("next", path);','''  target.searchParams.set("next", path);
  // 访客凭据在跳转期间可能过期，续期不可降级为开户。
  if (req.cookies.has("__Host-tingye_visitor")) target.searchParams.set("resume", "1");''')
    replace(proxy, '    return redirectToLogin(req, { clearCookie: Boolean(token) });', '''    if (GUEST_ENABLED && req.method === "GET" && canEnterAsGuest(pathname)) {
      return redirectToGuest(req, normalizeInternalReturnPath(pathname + search, "/chat"));
    }
    return redirectToLogin(req, { clearCookie: Boolean(token) });''')


def install_guest_drafts(web):
    auth = web / "hooks/useAuthStatus.ts"
    replace(auth, '  isAdmin: boolean;', '  isAdmin: boolean;\n  isGuest?: boolean;')
    if 'isGuest: Boolean(status?.tingye_guest)' not in auth.read_text(encoding="utf-8"):
        replace(auth, '    isAdmin: status?.role === "admin",', '''    isAdmin: status?.role === "admin",
    isGuest: status?.role === "user" && /^访客-[a-f0-9]{16}$/.test(status.username ?? ""),''')

    gate = web / "components/access/CapabilityGate.tsx"
    replace(gate, 'import { usePathname } from "next/navigation";', '''import { usePathname } from "next/navigation";
import { useAuthStatus } from "@/hooks/useAuthStatus";''')
    replace(gate, '  const capability = capabilityForPath(pathname);', '''  const { isGuest } = useAuthStatus();
  // 访客可以整理考后草稿，模型可用性继续独立控制发送。
  const canDraft = isGuest && (pathname === "/chat" || pathname.startsWith("/chat/"));
  const capability = canDraft ? null : capabilityForPath(pathname);''')

    workspace = web / "features/chat/components/ChatWorkspace.tsx"
    replace(workspace, 'import { useActiveWorkspaceId } from "@/hooks/useActiveWorkspaceId";',
            '''import { useActiveWorkspaceId } from "@/hooks/useActiveWorkspaceId";
import { useAuthStatus } from "@/hooks/useAuthStatus";
import { useCapabilityAccess } from "@/components/access/CapabilityAccessContext";''')
    replace(workspace, '  const requestedWorkspaceId = useActiveWorkspaceId() || null;', '''  const requestedWorkspaceId = useActiveWorkspaceId() || null;
  const { isGuest } = useAuthStatus();
  const { loading: modelAccessLoading, hasLlm } = useCapabilityAccess();
  const guestDraftOnly = Boolean(isGuest && (modelAccessLoading || !hasLlm));''')
    replace(workspace, '                composerRef={composerRef}', '''                composerRef={composerRef}
                draftOnly={guestDraftOnly}''')

    composer = web / "components/chat/home/ChatComposer.tsx"
    replace(composer, '  modelSelectorInTray = false,', '  modelSelectorInTray = false,\n  draftOnly = false,')
    replace(composer, '  modelSelectorInTray?: boolean;', '  modelSelectorInTray?: boolean;\n  draftOnly?: boolean;')
    replace(composer, '      // A refused submission must leave the draft in the input.',
            '''      // A refused submission must leave the draft in the input.
      if (draftOnly) return false;''')
    replace(composer, '      cancelDraftSave, enqueueDraftWrite, focusTextarea, isStreaming, onRequestConfigConfirm, onSend],',
            '      cancelDraftSave, draftOnly, enqueueDraftWrite, focusTextarea, isStreaming, onRequestConfigConfirm, onSend],')
    replace(composer, '  const hasIntent = hasContent || hasReferences;',
            '  const hasIntent = !draftOnly && (hasContent || hasReferences);')
    replace(composer, '          {inputFooter}', '''          {inputFooter}
          {draftOnly ? (
            <p className="px-3 pt-2 text-xs text-[var(--muted-foreground)]" role="status">
              访客可以整理题目和草稿。接入可用模型后即可发送。
            </p>
          ) : null}''')


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    localize(parser.parse_args().source.resolve())
