"""回环模拟题库服务中断和旧脚本过期。保留原有浏览器记录，不访问生产、第三方 AI 或音响。"""
from learning import BASE,OUT,WIDTHS,context,expect,sync_playwright
import re

def check(browser,width):
    ctx,page=context(browser,width)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    try:
        row=ctx.request.get(BASE+'/api/library?view=timing').json()[0]
        size=len(row['questions'])
        def begin(tab):
            tab.evaluate("""([id,n])=>{
              localStorage.setItem('tingye.exam.v1',JSON.stringify({
                paperId:id,id:'hold-one',owner:'previous',status:'active',choices:[0,...Array(n-1).fill(null)],
                flags:Array(n).fill(false),heardTo:0,cursor:0,startedAt:Date.now()-30000,endsAt:Date.now()+300000
              }))
            }""",[row['id'],size])
        def fail(route):route.fulfill(status=503,json={'error':'临时离线'})
        def changed(route):route.fulfill(status=410,json={'error':'已过期'})
        def protected():
            expect(page.locator('body')).to_have_class(re.compile('exam-in-progress'))
            expect(page.locator('[data-exam-check] [data-act=reload]')).to_be_visible()
            expect(page.locator('.paper-library,.answer-review,.vocab-row,#studio:not([hidden]),#ask-form')).to_have_count(0)
        # 冷启动，模考指针可读但题库 503。通过 hash 更换栏目不得读到答案。
        page.goto(BASE+'/icon.svg')
        begin(page)
        pattern=BASE+'/api/library?view=study'
        page.route(pattern,fail)
        page.goto(BASE+'/#studio')
        protected()
        page.evaluate("location.hash='vocab'")
        page.wait_for_timeout(140)
        protected()
        page.screenshot(path=OUT/f'{width}-offline.png')
        page.unroute(pattern,fail)
        page.locator('[data-exam-check] [data-act=reload]').click()
        expect(page.locator('[data-exam-action=resume]')).to_be_visible()
        expect(page.locator('[data-exam-choice="0"]').first).to_be_checked()
        # 卸载旧页后恢复普通目录，再模拟另一窗口开考及终止。
        page.evaluate("localStorage.removeItem('tingye.exam.v1')")
        page.goto('about:blank')
        page.goto(BASE+'/')
        expect(page.locator('.volume-link')).to_have_count(72)
        page.route(pattern,fail)
        other=ctx.new_page()
        other.goto(BASE+'/icon.svg')
        begin(other)
        protected()
        other.evaluate("localStorage.removeItem('tingye.exam.v1')")
        expect(page.locator('.volume-link')).to_have_count(72)
        expect(page.locator('body')).not_to_have_class(re.compile('exam-in-progress'))
        other.close()
        page.unroute(pattern,fail)
        # 已被浏览器记住的动态 import 失败，只能由学生决定重新加载。
        feature=re.compile(r'/(ty-)?learning-pages(-[a-zA-Z0-9]+)?\.js')
        page.route(feature,changed)
        page.evaluate("location.hash='vocab'")
        expect(page.locator('[data-act=reload-page]')).to_be_visible()
        page.unroute(feature,changed)
        page.locator('[data-act=reload-page]').click()
        expect(page.locator('[data-wb=new]').first).to_be_visible()
        # 真实搜索用语、短年份和「听力」与「无听力」不会串卷。
        page.goto(BASE+'/#papers')
        search=page.locator('.archive-search input')
        for q,n in [('2024年12月四级真题第一套',1),('24年12月',6),('四级真题',36),('六级听力',30),('听力',58),('无听力',14)]:
            search.fill(q)
            expect(page.locator('.volume-link')).to_have_count(n)
        assert not errors,errors
        print(width,'interrupted recovery, cross-tab release, expired module, search OK',flush=True)
    finally:ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for w in WIDTHS:check(browser,w)
        browser.close()
