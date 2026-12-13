"""院校真题收藏、原音连听与跳回，不写真实浏览器或主动外连。"""
from learning import BASE,OUT,WIDTHS,context,expect,sync_playwright

def run(browser,w):
    ctx,p=context(browser,w)
    loc=p.locator
    errors=[]
    p.on('pageerror',lambda exc:errors.append(str(exc)))
    try:
        p.goto(BASE+'/#studio',wait_until='networkidle')
        def tools():
            if not loc('#study-tools').evaluate('(d)=>d.open'):loc('#study-tools summary').first.click()
        tools()
        loc('#pin-line').click()
        expect(loc('#pin-line')).to_have_attribute('aria-pressed','true')
        loc('#study-tools [data-act=sentence-list]').click()
        card=loc('.sl-player')
        expect(card.locator('.sl-reader p').first).not_to_be_empty()
        assert card.locator('audio').evaluate('(a)=>a.paused')
        card.locator('[data-sl=reveal]').click()
        expect(card.locator('.sl-reader p').first).to_contain_text('跟读')
        card.locator('[data-sl=reveal]').click()
        card.locator('[data-sl=rate]').select_option('0.9')
        card.locator('[data-sl=repeat]').select_option('2')
        card.locator('[data-sl=gap]').select_option('0')
        card.locator('[data-sl=play]').click()
        p.wait_for_function("()=>{const a=document.querySelector('.sl-player audio');return a&&!a.paused&&a.muted&&a.currentTime>0&&a.readyState>=2}")
        assert p.evaluate("document.getElementById('dialog').scrollWidth<=document.getElementById('dialog').clientWidth+1")
        p.screenshot(path=OUT/f'{w}-playlist.png')
        a=card.locator('audio').element_handle()
        assert a.evaluate('el=>el.playbackRate')==0.9
        card.locator('[data-sl=origin]').click()
        expect(loc('#dialog')).not_to_be_visible()
        assert a.evaluate('el=>el.paused&&!el.getAttribute("src")')
        p.goto(BASE+'/#progress')
        loc('#other-view [data-act=sentence-list]').click()
        expect(card.locator('[data-sl=pin]')).to_have_attribute('aria-pressed','true')
        card.locator('[data-sl=pin]').click()
        expect(card.locator('[data-sl=pin]')).to_have_attribute('aria-pressed','false')
        p.keyboard.press('Escape')
        assert not errors,errors
        print(w,'playlist ok')
    finally:ctx.close()

if __name__=='__main__':
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for width in WIDTHS:run(browser,width)
        browser.close()
