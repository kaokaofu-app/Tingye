"""校验课内收藏、撤销锁等待、查词和生词本返回原句。只用隔离的本机静音浏览器。"""
from learning import BASE, OUT, WIDTHS, context
from playwright.sync_api import sync_playwright, expect


def check(browser, width):
    ctx, p = context(browser, width)
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))

    def navigate(page):
        if p.locator('#mobile-menu').is_visible():
            p.locator('#mobile-menu').click()
        p.locator(f'.nav-item[href="#{page}"]:visible').first.click()

    def lesson(identifier, search):
        p.locator('#library-search').fill(search)
        p.locator(f'#bank-items [data-act=open-lesson][data-lesson="{identifier}"]').click()
        p.locator('#studio:not([hidden])').wait_for()
        words()

    def words():
        if not p.locator('[data-act=lesson-words]').is_visible():
            p.locator('#study-tools summary').click()
        p.locator('[data-act=lesson-words]').click()
        p.locator('#dialog[data-kind=lesson-words]').wait_for()

    def button(term):
        return p.locator('.vocab-row').filter(has=p.get_by_text(term, exact=True)).locator('button')

    def entries():
        return p.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1'))?.words||{}")

    def collect(term):
        item = button(term)
        item.click()
        expect(item).to_have_text('已收藏')
        expect(item).to_be_disabled()
        return entries()[term]

    def close():
        p.keyboard.press('Escape')
        expect(p.locator('#dialog')).to_be_hidden()

    try:
        if width == 320:
            p.route('**/vocabulary-lines.mjs*', lambda route: route.fulfill(status=503, body='Offline'), times=1)
        p.goto(BASE + '/#bank')
        lesson('cet4-2020-12-1-n3', '2020年12月 四级')
        term = 'get stuck'
        if width == 320:
            button(term).click()
            expect(p.locator('.vocab-row [role=alert]')).to_contain_text('定位暂时无法加载')
            expect(button(term)).to_be_enabled()
            assert not entries()
        # 占用写锁，等收藏确实排队，再关闭原弹窗。之前旧请求会写入并重绘后来打开的词表。
        other = ctx.new_page()
        other.goto(BASE + '/#vocab')
        other.evaluate("""async()=>new Promise(resolve=>{
          navigator.locks.request('tingye.study.v1',()=>new Promise(unlock=>{
            window.release=unlock;resolve();
          }));
        })""")
        button(term).click()
        expect(button(term)).to_be_disabled()
        p.wait_for_function("""async()=> (await navigator.locks.query()).pending
          .some(lock=>lock.name==='tingye.study.v1')""")
        close()
        words()
        other.evaluate('async()=>{window.release();await navigator.locks.request("tingye.study.v1",()=>{});}')
        assert not entries()
        expect(button(term)).to_be_enabled()
        other.close()

        # 词组在第三段新闻中听到 got stuck，回听应落在 s3，不能用同名整卷的编号。
        saved = collect(term)
        assert saved['lineId'] == 's3' and saved['lessonId'] == 'cet4-2020-12-1-n3'
        p.screenshot(path=OUT / f'retry-vocabulary-{width}.png')
        close()
        navigate('vocab')
        p.locator('[data-wb=origin]').click()
        expect(p.locator('#studio:not([hidden]) .sentence.current .en')).to_contain_text('got stuck')
        navigate('bank')

        # 没有出现词组原形或可靠变体时，只收藏释义，不显示虚假的原句入口。
        lesson('cet4-2020-12-1-n1', '2020年12月 四级')
        missing = collect('pose a threat to')
        assert not missing['lineId'] and not missing['lessonId'] and missing['lessonTitle']
        expect(p.locator('.vocab-row [role=status]')).to_contain_text('暂未找到可核对的原句')
        close()
        navigate('vocab')
        p.locator('[data-word-search]').fill('pose a threat to')
        expect(p.locator('[data-wb=origin]')).to_have_count(0)
        navigate('bank')

        # “构成”和“弥补”都能命中英文。校验这课指定的词义，防止误用最早的一次。
        lesson('cet4-2026-06-2-full', '2026年6月 四级 第二套')
        assert collect('make up')['lineId'] == 'p7s1'
        assert len(entries()) == 3
        assert not errors, errors
        print(width, 'vocabulary lock, phrase, skipped and homonym OK', flush=True)
    except Exception:
        print(width, p.url, errors, p.locator('body').inner_text()[:350], flush=True)
        p.screenshot(path=OUT / f'retry-vocabulary-{width}-failure.png')
        raise
    finally:
        ctx.close()


if __name__ == '__main__':
    with sync_playwright() as runtime:
        edge = runtime.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            for w in WIDTHS:
                check(edge, w)
        finally:
            edge.close()
