"""交卷后再写一版。真实浏览器写入、刷新、冲突与导出，AI 请求一律拦截。"""
from learning import WIDTHS, OUT, BASE, PAPER, KEY, context, sync_playwright, expect
import json
def run(browser,w):
    ctx,p=context(browser,w);issues=[];hits=[]
    p.on('pageerror',lambda e:issues.append(str(e)))
    p.on('request',lambda r:hits.append(r.url) if '/api/explain' in r.url else None)
    def loc(s):return p.locator(s)
    def hit(s):loc(s).first.click()
    def capture(name):
        p.wait_for_timeout(100)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        p.screenshot(path=OUT/f'writing-{name}-{w}.png')
    try:
        p.goto(BASE+'/practice/index.html?paper='+PAPER)
        original='A student write a report.\nStudents should learn from their mistakes.'
        edited='A student writes a short report.\nStudents should learn from mistakes.'
        loc('#draft-writing').fill(original)
        assert not loc('a[href*="paperAction=revise"]').count()
        loc('#draft-translation').fill('A second answer.')
        p.get_by_role('button',name='交卷并查看结果',exact=True).click()
        p.get_by_role('button',name='确认交卷',exact=True).click()
        loc('#report').wait_for()
        def raw():return p.evaluate('k=>localStorage.getItem(k)',KEY)
        before=raw()
        assert json.loads(before)['result']['drafts']['writing']==original
        ref=loc('#part-writing a[href*="paperAction=revise"]')
        href=ref.get_attribute('href')
        ref.click()
        input=loc('[data-revision]')
        expect(input).to_have_value(original)
        input.fill(edited)
        hit('[data-version=diff]')
        expect(loc('[data-diff-text] ins').first).to_be_visible()
        expect(loc('[data-diff-text] del').first).to_be_visible()
        capture('compare')
        hit('[data-save-revision]')
        expect(loc('[data-save-revision]')).to_be_disabled()
        assert raw()==before
        p.reload()
        if w<=880:hit('[data-pane=work]')
        hit('[data-version=edit]')
        expect(input).to_have_value(edited)
        hit('[data-ask-revision]')
        expect(loc('#attach-draft')).not_to_be_checked()
        loc('#attach-draft').check()
        expect(loc('#paper-draft')).to_have_value(edited)
        p.keyboard.press('Escape')
        second=ctx.new_page();second.goto(BASE+href)
        other=second.locator('[data-revision]')
        expect(other).to_have_value(edited)
        input.fill('Pending sentence from the first tab.')
        other.fill('New text from another tab.')
        second.locator('[data-save-revision]').click()
        expect(loc('.rev-conflict')).to_be_visible()
        expect(input).to_have_value('Pending sentence from the first tab.')
        hit('[data-other]');expect(input).to_have_value('New text from another tab.')
        second.close()
        input.fill('A <b>plain</b> text.')
        p.reload()
        if w<=880:hit('[data-pane=work]')
        expect(input).to_have_value('A <b>plain</b> text.')
        hit('[data-version=diff]')
        assert not loc('[data-diff-text] b').count()
        hit('[data-save-revision]')
        expect(loc('[data-save-revision]')).to_be_disabled()
        with p.expect_download() as item:hit('[data-get-revision]')
        text=item.value.path().read_text(encoding='utf-8')
        assert 'A <b>plain</b> text.' in text and original in text
        assert raw()==before and not issues and not hits,(issues,hits)
        p.goto(BASE+href.replace('writing','translation'))
        expect(input).to_have_value('A second answer.')
        input.fill('A revised translation.');hit('[data-save-revision]')
        expect(loc('[data-save-revision]')).to_be_disabled()
        assert raw()==before
        print(w,'OK graded writing + translation, local diff, isolated drafts, reload, cross-tab conflict, opt-in AI and export')
    except BaseException:
        print(w,p.url,issues,loc('body').inner_text()[:245])
        p.screenshot(path=OUT/f'error-{w}.png');raise
    finally:ctx.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for w in WIDTHS:run(b,w)
        finally:b.close()
