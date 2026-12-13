"""使用隔离、静音的 Edge 测试访客入口。所有 HTTP 请求在浏览器内应答，不访问外部站点。"""
from pathlib import Path
import subprocess
from urllib.parse import urlsplit
import unittest

from playwright.sync_api import expect, sync_playwright


PAGE = Path(__file__).resolve().parents[1]/"deploy/study-room/guest-entry.html"
ORIGIN = "https://study.invalid"
ENTRY = "/api/auth/guest-access"


class EntryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        playwright = cls.enterClassContext(sync_playwright())
        cls.browser = playwright.chromium.launch(channel="msedge",headless=True,args=["--mute-audio"])
        cls.addClassCleanup(cls.browser.close)

    def open(self, size, states, next_page, dark=False):
        context=self.browser.new_context(viewport={"width":size,"height":640},offline=True,
                                         color_scheme="dark" if dark else "light",service_workers="block")
        self.addCleanup(context.close)
        page=context.new_page()
        page.set_default_timeout(5000)
        self.errors=[]
        self.actions=[]
        self.queries=[]
        page.on("pageerror",lambda exc:self.errors.append(str(exc)))
        html=PAGE.read_text("utf8").replace("{{NONCE}}","dGluZ3ll")
        def serve(route):
            request=route.request
            parsed=urlsplit(request.url)
            if parsed.netloc!="study.invalid":
                self.errors.append("出现跨站请求")
                return route.abort()
            if parsed.path==ENTRY and request.method=="GET":
                return route.fulfill(content_type="text/html; charset=utf-8",body=html,headers={
                    "Content-Security-Policy":"default-src 'none'; script-src 'nonce-dGluZ3ll'; "
                    "style-src 'nonce-dGluZ3ll'; connect-src 'self'; base-uri 'none'; form-action 'none'"
                })
            if parsed.path==ENTRY or parsed.path=="/api/auth/status":
                self.actions.append((request.method,parsed.path))
                self.queries.append(parsed.query)
                state=states.pop(0)
                if state=="disconnect":
                    return route.abort()
                if isinstance(state,dict):
                    return route.fulfill(json=state)
                return route.fulfill(status=state,body="")
            if parsed.path in ("/chat","/notebook","/login"):
                return route.fulfill(content_type="text/html",body="<main>ready</main>")
            self.errors.append("未预计的导航")
            return route.abort()
        context.route("**/*",serve)
        page.goto(ORIGIN+ENTRY+"?next="+next_page)
        return page

    def test_small_screen_pressure_and_keyboard_retry(self):
        page=self.open(320,[507,429,204,{"authenticated":True}],"%2Fnotebook%3Fpaper%3D1%23draft",dark=True)
        retry=page.get_by_role("button",name="重试")
        status=page.get_by_role("status")
        expect(status).to_contain_text("暂时没有足够空间")
        expect(retry).to_be_visible()
        self.assertGreaterEqual(retry.bounding_box()["height"],44)
        self.assertFalse(page.evaluate("document.documentElement.scrollWidth>innerWidth"))
        page.keyboard.press("Tab")
        expect(retry).to_be_focused()
        page.keyboard.press("Enter")
        expect(status).to_contain_text("访问较多")
        expect(retry).to_be_focused()
        retry.click()
        page.wait_for_url(ORIGIN+"/notebook?paper=1#draft")
        self.assertEqual(self.actions,[("POST",ENTRY)]*3+[("GET","/api/auth/status")])
        self.assertEqual(self.errors,[])

    def test_network_and_cookies_recover_without_external_navigation(self):
        page=self.open(1024,["disconnect",204,{"authenticated":False},204,{"authenticated":True}],
                       "https%3A%2F%2Foutside.invalid%2F")
        retry=page.get_by_role("button",name="重试")
        status=page.get_by_role("status")
        expect(status).to_contain_text("网络连接中断")
        retry.click()
        expect(status).to_contain_text("Cookie")
        retry.click()
        page.wait_for_url(ORIGIN+"/chat")
        self.assertEqual(self.errors,[])

    def test_resume_waits_for_explicit_choice_before_opening_another_space(self):
        page=self.open(360,[409,204,{"authenticated":True}],"%2Fnotebook&resume=1#context=old")
        expect(page.get_by_role("status")).to_contain_text("原访客身份已失效")
        self.assertEqual(self.queries,["resume=1"])
        page.get_by_role("button",name="重新进入研习室").click()
        page.wait_for_url(ORIGIN+"/chat")
        self.assertEqual(self.queries,["resume=1","",""])
        self.assertEqual(self.errors,[])

    def test_identity_change_in_second_tab_requires_explicit_choice(self):
        for notify in (
            "()=>localStorage.setItem('deeptutor.authBoundary','changed')",
            "()=>new BroadcastChannel('tingye-study-session').postMessage('session-changed')",
        ):
            with self.subTest(notify=notify):
                page=self.open(390,[429,204,{"authenticated":True}],"%2Fnotebook#context=previous")
                expect(page.get_by_role("status")).to_contain_text("访问较多")
                page.evaluate("sessionStorage.setItem('tingye.reviewDraft','previous')")
                other=page.context.new_page()
                other.goto(ORIGIN+"/chat")
                other.evaluate(notify)
                expect(page.get_by_role("status")).to_contain_text("原访客身份已失效")
                self.assertEqual(self.actions,[("POST",ENTRY)])
                page.get_by_role("button",name="重新进入研习室").click()
                page.wait_for_url(ORIGIN+"/chat")
                self.assertIsNone(page.evaluate("sessionStorage.getItem('tingye.reviewDraft')"))
                self.assertEqual(self.errors,[])

    def test_persisted_history_checks_identity_before_reload(self):
        # 用本机 Web 工具链转译正式适配器。模拟浏览器恢复缓存触发的两种事件，断言发生的真实导航。
        web=PAGE.parents[2]/"upstream/study-room/web"
        script="""const ts=require('typescript'),fs=require('node:fs');
        const source=fs.readFileSync(process.argv[1],'utf8');
        process.stdout.write(ts.transpileModule(source,{compilerOptions:{
          target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS
        }}).outputText);"""
        js=subprocess.check_output(["node","-e",script,str(PAGE.with_name("session-boundary.ts"))],
                                   cwd=web,encoding="utf8")
        for response,destination,keep in (
            ({"authenticated":True,"user_id":"a"},"/chat",True),
            ({"authenticated":True,"user_id":"b"},"/login",False),
            ({"authenticated":False},"/login",False),
            ("disconnect","/login",True),
        ):
            with self.subTest(response=response):
                page=self.open(460,[204,{"authenticated":True},response],"%2Fchat")
                page.wait_for_url(ORIGIN+"/chat")
                page.evaluate("""js=>{
                  const mod={};new Function('exports',js)(mod)
                  mod.rememberStudyUser('a');mod.protectStudyHistory()
                  sessionStorage.setItem('tingye.review.v1.a','private')
                  dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}))
                }""",js)
                self.assertEqual(page.evaluate("document.documentElement.dataset.studyClosed"),"true")
                with page.expect_navigation(wait_until="domcontentloaded"):
                    page.evaluate("dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
                self.assertEqual(page.url,ORIGIN+destination)
                self.assertEqual(page.evaluate("sessionStorage.hasOwnProperty('tingye.review.v1.a')"),keep)
                self.assertEqual(self.actions,[("POST",ENTRY),("GET","/api/auth/status"),("GET","/api/auth/status")])
                self.assertEqual(self.errors,[])


if __name__=="__main__":
    unittest.main(verbosity=2)
