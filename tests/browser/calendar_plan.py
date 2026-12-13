"""仅在本机打开独立的静音 Edge，检查文件，不读取或操作个人日历。"""
from pathlib import Path
from playwright.sync_api import expect, sync_playwright
from learning import BASE, OUT, WIDTHS, context

AXE = Path(__file__).resolve().parents[2] / 'deploy/learning-tools/node_modules/axe-core/axe.min.js'


def verify(browser, width):
    ctx, page = context(browser, width)
    errors, external = [], []
    page.on('pageerror', lambda e: errors.append(str(e)[:130]))

    def limit(route):
        url = route.request.url
        if url.startswith(('blob:', 'data:')):
            return route.continue_()
        if route.request.method not in ('GET', 'HEAD') or not url.startswith(BASE + '/') or '/api/explain' in url:
            external.append('unexpected request')
            return route.abort()
        route.continue_()

    ctx.route('**/*', limit)
    try:
        page.goto(BASE + '/#progress', wait_until='networkidle')
        page.locator('#study-backup').wait_for()
        button = page.locator('[data-calendar]')
        assert not button.count()
        # 用产品同一套 FSRS 算法给合成词排程。记录写入本次临时档案，完全不接触已有浏览器。
        page.evaluate("""async()=>{
          const {wordRatings}=await import('./word-review.mjs');
          const key='tingye.study.v1',data=JSON.parse(localStorage.getItem(key)||'{}');
          data.words={};
          for(const term of ['calendar-private-a','calendar-private-b']){
            const word={term,meaning:'隐私词义',at:Date.now()};
            word.review=(await wordRatings(word))[0].card;
            data.words[term]=word;
          }
          localStorage.setItem(key,JSON.stringify(data));
        }""")
        page.reload(wait_until='networkidle')
        summary = page.locator('.learning-schedule summary')
        summary.focus()
        page.keyboard.press('Enter')
        expect(button).to_be_visible()
        expect(page.locator('.learning-schedule ul')).to_contain_text('2 词')
        status = page.locator('.calendar-action [role=status]')
        button.focus()
        with page.expect_download() as event:
            page.keyboard.press('Enter')
        path = OUT / f'calendar-{width}.ics'
        assert event.value.suggested_filename.endswith('.ics')
        event.value.save_as(path)
        calendar = path.read_bytes().decode('utf-8')
        assert calendar.count('BEGIN:VEVENT') == 1 and 'SUMMARY:听页复习 · 2 词' in calendar
        assert '\r\nURL:' + BASE + '/#progress\r\n' in calendar
        assert all(x not in calendar for x in ['calendar-private', '隐私词义', 'VALARM', 'ATTENDEE', 'ORGANIZER'])
        expect(status).to_contain_text('已生成 1 天')
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        page.screenshot(path=OUT/f'calendar-{width}.png')
        if AXE.is_file():
            page.evaluate(AXE.read_text(encoding='utf8'))
            issues = page.locator('.learning-schedule').evaluate("""async e=>(await axe.run(e,{runOnly:{type:'tag',
              values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}))
              .violations.map(v=>[v.id,v.nodes.map(n=>n.target)])""")
            assert not issues, issues
        # 从导出文件里读取链接，实际打开并验证返回可见的学习记录。
        link = next(line[4:] for line in calendar.split('\r\n') if line.startswith('URL:'))
        page.goto(BASE + '/#vocab', wait_until='domcontentloaded')
        page.goto(link, wait_until='networkidle')
        expect(page.locator('#study-backup')).to_be_visible()
        assert not errors and not external, (errors, external)
        print(width, 'empty, FSRS, keyboard download, privacy, return link OK, axe:', AXE.is_file(), flush=True)
    finally:
        ctx.close()


if __name__ == '__main__':
    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            for w in WIDTHS:
                verify(browser, w)
        finally:
            browser.close()
