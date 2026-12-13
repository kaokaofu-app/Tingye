"""同一份真实卷，从交卷后的文章查词一直走到生词复习，不向外发音频、模型或用户材料。"""
from learning import WIDTHS, OUT, BASE, PAPER, KEY, context, sync_playwright, expect
import re,json

def run(browser,w):
    ctx,p=context(browser,w)
    issues=[];requests=[]
    p.on('pageerror',lambda e:issues.append(str(e)))
    p.on('request',lambda r:requests.append(r.url))
    loc=p.locator
    def snap(name):
        p.wait_for_timeout(120)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        p.screenshot(path=OUT/f'reading-{name}-{w}.png')
    try:
        p.goto(BASE+'/practice/index.html?paper='+PAPER)
        loc('#draft-writing').fill('Books help us think.')
        expect(loc('#part-writing .draft-details')).to_contain_text('4 词 / 120–180 · 还差 116 词')
        assert not loc('.passage-lookup').count()
        p.get_by_role('button',name='交卷并查看结果',exact=True).click()
        p.get_by_role('button',name='确认交卷',exact=True).click()
        loc('#report').wait_for()
        before=p.evaluate('k=>localStorage.getItem(k)',KEY)
        expect(loc('.passage-lookup')).to_have_count(4)
        loc('[data-first-question="46"] .passage-lookup').click()
        toggle=loc('.reading-switch button')
        expect(toggle).to_have_attribute('aria-pressed','true')
        text=loc('.reading-blocks details[open] .original-text')
        raw=text.inner_text()
        toggle.click()
        expect(text.locator('.reading-term')).to_have_count(0)
        assert text.inner_text()==raw
        toggle.click()
        remote=text.locator('.reading-term').filter(has_text=re.compile('^remote$')).first
        if w>600:
            remote.focus()
            remote.press('ArrowRight')
            assert p.evaluate("document.activeElement.textContent")== 'work'
            p.keyboard.press('ArrowLeft')
            p.keyboard.press('Enter')
        else:remote.tap()
        expect(loc('#word-term')).to_have_value('remote')
        expect(loc('.word-excerpt mark')).to_have_text('remote')
        expect(loc('#word-meaning')).to_have_value(re.compile('远程'))
        expect(loc('.phrase-list button').first).to_have_text('remote work')
        snap('gloss')
        loc('.phrase-list button').first.click()
        expect(loc('#word-meaning')).to_have_value('远程办公')
        expect(loc('.word-excerpt mark')).to_have_text('remote work')
        loc('#word-form [type=submit]').click()
        expect(loc('#word-form')).to_have_count(0)
        word=p.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1')).words['remote work']")
        assert word['reading']['number']==46 and word['reading']['paper']==PAPER
        assert word['reading']['text'].startswith('As many office workers')
        snap('passage')
        p.goto(BASE+'/#vocab')
        loc('[data-wb=origin]').first.click()
        expect(loc('.word-excerpt mark')).to_have_text('remote work')
        expect(loc('#word-meaning')).to_have_value('远程办公')
        p.keyboard.press('Escape')
        loc('[data-wb=review]').click()
        loc('[data-turn]').click()
        expect(loc('.wb-back blockquote')).to_have_text(word['reading']['text'])
        loc('[data-rating="3"]').click()
        expect(loc('.wb-done')).to_be_visible()
        p.keyboard.press('Escape')
        loc('[data-wb=edit]').first.click()
        loc('form input[name=term]').fill('relocate')
        loc('form input[name=definition]').fill('迁移')
        loc('#dialog-body form [type=submit]').click()
        expect(loc('[data-wb=origin]')).to_have_count(0)
        assert p.evaluate('k=>localStorage.getItem(k)',KEY)==before
        assert not any('/api/explain' in x or '/vendor/harper' in x for x in requests)
        assert not issues,issues
        print(json.dumps({'width':w,'term':word['term'],'context':word['reading']['number'],'errors':issues}))
    except Exception:
        print(issues, p.url)
        p.screenshot(path=OUT/f'reading-error-{w}.png')
        raise
    finally:ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in WIDTHS:run(b,width)
        finally:b.close()
