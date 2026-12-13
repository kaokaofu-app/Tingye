"""在真实的封底卷、合订册和 Markdown 示例中，交卷后分别直达范文和译文。"""
from learning import WIDTHS, OUT, BASE, context, sync_playwright, expect
import json

def run(browser,width):
    ctx,p=context(browser,width)
    errors=[];seen=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('request',lambda r:seen.append(r.url))
    loc=p.locator
    def click(s):loc(s).first.click()
    def screenshot(tag):
        p.wait_for_timeout(180)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        p.screenshot(path=OUT/f'reference-{tag}-{width}.png')
    try:
        for name,part,ref,cover in [('cet6-2025-06-1','writing',2,14),
                                    ('cet6-2022-09-2','translation',15,12),
                                    ('cet4-2026-06-1','translation','An old Chinese saying',8)]:
            p.goto(BASE+'/practice/index.html?paper='+name)
            loc('#draft-writing').fill('I value the chance to write this first draft.')
            loc('#draft-translation').fill('This is my own translation.')
            assert not loc('a[href*="paperAction=example"]').count()
            p.get_by_role('button',name='交卷并查看结果',exact=True).click()
            p.get_by_role('button',name='确认交卷',exact=True).click()
            loc('#report').wait_for()
            expect(loc('a[href*="paperAction=example"]')).to_have_count(2)
            click('#part-'+part+' a[href*="paperAction=example"]')
            block=loc('details[data-sample]')
            expect(block).to_have_attribute('open','')
            if type(ref)==int:
                expect(block.locator('select')).to_have_value(str(ref),timeout=15000)
                block.locator('canvas').wait_for(timeout=15000)
            else:
                expect(block.locator('.original-text')).to_contain_text(ref)
                assert '核对来源' not in block.inner_text()
            screenshot(name)
            click('details[data-print] > summary')
            expect(loc('details[data-print] select')).to_have_value(str(cover),timeout=15000)
            loc('details[data-print] canvas').wait_for(timeout=15000)
            assert not block.evaluate('n=>n.open')
            assert not block.locator('canvas').count()
            click('details[data-sample] > summary')
            if type(ref)==int:
                expect(block.locator('select')).to_have_value(str(ref),timeout=15000)
                block.locator('canvas').wait_for(timeout=15000)
            else:expect(block.locator('.original-text')).to_contain_text(ref)
            assert not loc('details[data-print] canvas').count()
            print(json.dumps(dict(width=width,id=name,part=part,page=ref,printed=cover)))
        assert not errors,errors
        assert not any('/api/explain' in x or '/vendor/harper' in x for x in seen)
    except Exception:
        print(errors,p.url)
        p.screenshot(path=OUT/f'reference-error-{width}.png')
        raise
    finally:ctx.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for w in WIDTHS:run(browser,w)
        finally:browser.close()
