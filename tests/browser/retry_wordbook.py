"""生词本、学习记录与错题本的交互回归，复用 learning.py 的本机隔离与静音约束。"""
from learning import BASE, OUT, WIDTHS, context
from playwright.sync_api import sync_playwright, expect
import time


def check(browser, width):
    ctx, p = context(browser, width)
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.goto(BASE + '/#vocab', wait_until='domcontentloaded')
    other = ctx.new_page()
    other.goto(BASE + '/icon.svg')
    p.bring_to_front()
    form = p.locator('#edit-vocab')
    export = p.locator('[data-act=export-words]')

    def open_word(term):
        p.locator('[data-wb=new]').first.click()
        form.locator('[name=term]').fill(term)
        form.locator('[name=definition]').fill('测试词义')

    def submit():
        form.locator('[type=submit]').click()

    def hide():
        p.keyboard.press('Escape')
        expect(p.locator('#dialog')).not_to_be_visible()

    def words():
        return p.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1'))?.words || {}")

    def await_lock(test):
        # 在严格 CSP 下不用字符串 eval，也不靠任意延时猜测锁的状态。
        end = time.monotonic() + 5
        while not other.evaluate(test):
            if time.monotonic() > end:
                raise AssertionError('锁状态未按预期切换')
            other.wait_for_timeout(25)

    def lock():
        other.evaluate("""()=>{navigator.locks.request('tingye.study.v1',()=>new Promise(r=>window.unlock=r));}""")
        await_lock('typeof window.unlock==="function"')

    def unlock():
        other.evaluate('()=>{unlock();delete window.unlock;}')
        await_lock("""async()=>{const {held,pending}=await navigator.locks.query();
             return ![...held,...pending].some(v=>v.name==='tingye.study.v1');}""")

    def forget():
        p.locator('[data-wb=review]').click()
        p.locator('[data-turn]').click()
        p.locator('[data-rating="1"]').click()

    def advance_to_due():
        # 用 FSRS 实际排程，不假定第一次点“忘了”必定在某个固定分钟数后到期。
        delta = p.evaluate("""Date.parse(JSON.parse(localStorage.getItem('tingye.study.v1'))
          .words.example.review.dueAt)-Date.now()""")
        assert delta > 0
        p.clock.fast_forward(delta + 1000)
        p.clock.run_for(350)

    try:
        expect(export).not_to_be_visible()
        lock()
        open_word('cancelled')
        submit()
        expect(form.locator('[type=submit]')).to_be_disabled()
        hide()
        open_word('example')
        unlock()
        expect(form.locator('[name=term]')).to_have_value('example')
        assert words() == {}
        submit()
        expect(export).to_be_visible()
        with p.expect_download() as download:
            export.click()
        assert '"example","测试词义"' in download.value.path().read_text('utf-8-sig')

        # 评分和删除也可能排队。离开原来的对话框后不得迟写，更不能关掉随后打开的表单。
        lock()
        forget()
        hide()
        unlock()
        assert 'review' not in words()['example']
        lock()
        p.locator('[data-wb=edit]').click()
        p.locator('[data-wb=remove]').click()
        p.locator('[data-confirm-remove]').click()
        hide()
        open_word('draft')
        unlock()
        expect(form.locator('[name=term]')).to_have_value('draft')
        assert list(words()) == ['example']
        hide()

        # 从编辑到确认的间隙，另一个窗口可能已经更新释义。取消要还原草稿，确认不能覆盖新版本。
        p.locator('[data-wb=edit]').click()
        form.locator('[name=definition]').fill('正在编辑的释义')
        p.locator('[data-wb=remove]').click()
        p.locator('[data-cancel-remove]').click()
        expect(form.locator('[name=definition]')).to_have_value('正在编辑的释义')
        other.evaluate("""()=>{const key='tingye.study.v1',data=JSON.parse(localStorage.getItem(key));
            data.words.example.meaning='新版本';
            localStorage.setItem(key,JSON.stringify(data));}""")
        p.locator('[data-wb=remove]').click()
        p.locator('[data-confirm-remove]').click()
        expect(p.locator('#dialog-body [role=alert]')).to_contain_text('另一页')
        assert words()['example']['meaning'] == '新版本'
        hide()

        # 后续只验证站内到期计时，关闭辅助页，避免给另一个标签也注入模拟时钟。
        other.close()
        p.clock.install()
        forget()
        p.locator('.wb-done').wait_for()
        hide()
        expect(p.locator('[data-wb=review]')).not_to_be_visible()
        advance_to_due()
        expect(p.locator('[data-wb=review]')).to_be_visible()
        forget()
        p.locator('.wb-done').wait_for()
        hide()
        p.evaluate("location.hash='#progress'")
        p.locator('[data-backup=save]').wait_for()
        expect(p.locator('[data-plan=words]')).not_to_be_visible()
        advance_to_due()
        expect(p.locator('[data-plan=words]')).to_be_visible()

        p.evaluate("location.hash='#vocab'")
        open_word('discard-on-navigation')
        p.go_back()
        expect(p.locator('#dialog')).not_to_be_visible()
        expect(p.locator('[data-backup=save]')).to_be_visible()
        p.evaluate("location.hash='#vocab'")
        p.locator('[data-wb=edit]').click()
        p.locator('[data-wb=remove]').click()
        p.locator('[data-confirm-remove]').click()
        expect(export).not_to_be_visible()
        assert words() == {}
        assert not errors, errors
        print(width, 'word locks, CSV, two scheduled refreshes, navigation and last removal OK', flush=True)
    except Exception:
        p.screenshot(path=OUT / f'word-retry-{width}-failure.png')
        print(errors, flush=True)
        raise
    finally:
        ctx.close()


if __name__ == '__main__':
    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            for w in WIDTHS:
                check(browser, w)
        finally:
            browser.close()
