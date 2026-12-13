"""旧页面停在目录时切到新版服务器，验证动态分包、草稿、复盘和恢复。仅两个本机副本。"""
import os, re
from urllib.parse import urlsplit
from learning import BASE,OUT,WIDTHS,context,expect,sync_playwright

NEW=os.environ['TINGYE_QA_NEW_ORIGIN'].rstrip('/')
assert urlsplit(NEW).hostname in ('127.0.0.1','localhost','::1') and NEW!=BASE

def run(browser,width):
    ctx,page=context(browser,width)
    errors=[]
    transferred=[]
    page.on('pageerror',lambda error:errors.append(str(error)))
    def switch(route):
        path=route.request.url.removeprefix(BASE)
        assert route.request.method in ('GET','HEAD') and path.startswith('/'),path
        response=route.fetch(url=NEW+path,max_redirects=0)
        transferred.append((path,response.status))
        route.fulfill(response=response)
    try:
        page.goto(BASE+'/')
        expect(page.locator('.volume-link')).to_have_count(72)
        # 标签页主脚本已在内存中，再将之后的所有请求切到另一份真实发布目录。
        page.route(BASE+'/**',switch)
        page.locator('.listen-shortcut').click()
        page.locator('#studio .q-prompt').wait_for(state='attached')
        if width<=760: page.locator('[data-act=jump-question]').click()
        page.locator('[data-option]').first.click()
        expect(page.locator('#rail-progress')).to_contain_text('已选 1')
        page.locator('[data-act=ask-ai]').click()
        expect(page.locator('#followup')).to_be_visible()
        page.keyboard.press('Escape')
        page.locator('#listen-mode').select_option('intensive')
        expect(page.locator('#listening-session')).to_be_visible()
        page.locator('#listen-mode').select_option('reading')
        page.evaluate("location.hash='vocab'")
        expect(page.locator('[data-wb=new]').first).to_be_visible()
        page.evaluate("location.hash='studio'")
        if width<=760: page.locator('[data-act=jump-question]').click()
        expect(page.locator('[data-option]').first).to_have_attribute('aria-pressed','true')
        page.reload()
        page.locator('#studio .q-prompt').wait_for(state='attached')
        expect(page.locator('[data-option]').first).to_be_visible()
        expect(page.locator('[data-option]').first).to_have_attribute('aria-pressed','true')
        page.locator('[data-act=submit]').click()
        expect(page.locator('#rail-progress')).to_contain_text('已核对 1')
        page.screenshot(path=OUT/f'{width}-retained.png')
        assert not errors,errors
        assert all(s<400 for n,s in transferred),[(n,s) for n,s in transferred if s>=400]
        parts=[n for n,s in transferred if n.startswith('/ty-') and n.endswith('.js')]
        assert any(re.match('/ty-learning-pages-',n) for n in parts),parts
        print(width,len(parts),'chunks, switched deployment with saved answer and new UI OK',flush=True)
    finally: ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for size in WIDTHS:run(browser,size)
        browser.close()
