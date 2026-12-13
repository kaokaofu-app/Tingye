"""真实交卷 → 考后首次误选 → 独立重练 → D+1/3/5/7。时间仅在测试浏览器内前进。"""
from learning import BASE, KEY, OUT, PAPER, WIDTHS, context
from playwright.sync_api import sync_playwright, expect
import json


def check(browser, width):
    ctx, p = context(browser, width)
    errors, report = [], []
    p.on('pageerror', lambda e: errors.append(str(e)))
    data = ctx.request.get(BASE + '/api/papers/' + PAPER).json()
    q1, q32 = data['listening']['keys']['1'], data['reading']['keys']['32']
    wrong = lambda letter: 'ABCD'[(ord(letter) - 64) % 4]

    def read(key):
        return p.evaluate('key=>JSON.parse(localStorage.getItem(key))', key)

    def correction(n):
        section = 'reading' if n >= 26 else 'listening'
        return read(f'tingye.correction.{PAPER}.{section}.{n}')

    def answer_audio(choice):
        if width <= 760:
            p.locator('[data-act=jump-question]').click()
        expect(p.locator('.q-kicker b')).to_have_text('Q01')
        assert not p.locator('.answer-review,.evidence-tag').count()
        p.locator('[data-option]').nth(ord(choice) - 65).click()
        p.locator('[data-act=submit]').click()
        expect(p.locator('.answer-review')).to_be_visible()
        assert p.locator('.evidence-tag').count() > 0

    def enter(n, state):
        p.locator(f'.book-tabs [data-state={state}]').click()
        p.locator('[data-review-search]').fill(f'第 {n} 题')
        expect(p.locator('[data-review-count]')).to_have_text('1 题')
        p.locator('.book-row [data-practice]').click()

    def answer(n, state, choice):
        enter(n, state)
        if n == 1:
            p.locator('#studio:not([hidden])').wait_for()
            answer_audio(choice)
            p.locator('[data-act=back-mistakes]').click()
        else:
            panel = p.locator('#reading-retry')
            expect(panel.locator('#rr-heading')).to_contain_text('第 32 题')
            panel.locator('input').first.wait_for(state='attached')
            assert not panel.locator('input:checked,[data-mark]').count()
            p.keyboard.press(choice)
            panel.locator('button[type=submit]').click()
            expect(panel.locator('.rr-save')).to_contain_text('已')
            panel.locator('.rr-primary').click()
        p.locator('.book-tabs').wait_for()
        row = correction(n)
        assert row['done'] == (choice == (q1 if n == 1 else q32))
        assert row['review']['choice'] == choice
        assert row['first'] == (wrong(q1) if n == 1 else '')
        assert read(KEY)['result'] == score
        return row['review']

    def submit_paper():
        p.get_by_role('button', name='交卷并查看结果', exact=True).click()
        p.get_by_role('button', name='确认交卷', exact=True).click()
        p.locator('#report').wait_for()

    try:
        # 本卷原作答为正确，考后重做才首次失误。错题本必须记录这次误选，原卷仍显示答对。
        url = BASE + '/practice/index.html?paper=' + PAPER
        p.goto(url, wait_until='domcontentloaded')
        p.locator('#q1 button[aria-pressed]').nth(ord(q1) - 65).click()
        submit_paper()
        score = read(KEY)['result']
        assert score['right'] == 1 and score['blank'] == 54
        assert correction(1) is None
        p.locator('#q1 .review-tools a[href*="paperAction=evidence"]').click()
        p.locator('#studio:not([hidden]) .answer-review').wait_for()
        p.locator('#study-tools summary').click()
        p.locator('[data-act=retry-question]').click()
        # 考后主动再做，在 F5 后仍应是独立作答，不能切回已揭晓的整卷成绩。
        p.reload(wait_until='networkidle')
        answer_audio(wrong(q1))
        first = correction(1)
        assert first['first'] == wrong(q1) and first['review']['choice'] == wrong(q1)
        assert first['paper'] == PAPER and '四级第一套' in first['title']
        assert read(KEY)['result'] == score
        print(width, 'submitted', q1, 'first wrong on review', first['first'], first['title'], flush=True)

        p.goto(BASE + '/#mistakes', wait_until='networkidle')
        expect(p.locator('[data-review-count]')).to_have_text('55 题')
        p.clock.install()
        initial = answer(1, 'open', q1)
        repeat = answer(1, 'done', q1)
        assert initial['stage'] == repeat['stage'] == 1 and initial['anchor'] == repeat['anchor']
        assert answer(32, 'open', q32)['stage'] == 1
        p.locator('.book-tabs [data-state=due]').click()
        p.locator('[data-review-search]').fill('')
        p.locator('[data-review-search]').blur()
        expect(p.locator('[data-review-count]')).to_have_text('0 题')

        # 第三天阅读再次出错，重新独立答对后，只有它按新的起算日期排程。
        days = {1: [1, 32], 3: [1, 32], 4: [32], 5: [1], 6: [32], 7: [1], 8: [32], 10: [32]}
        for day in range(1, 11):
            delta = p.evaluate('''()=>{const now=new Date(),next=new Date(now);
                next.setDate(next.getDate()+1);return next.setHours(0,0,0,0)-Date.now();}''')
            p.clock.fast_forward(delta + 1000)
            p.clock.run_for(350)
            due = days.get(day, [])
            expect(p.locator('[data-review-count]')).to_have_text(f'{len(due)} 题')
            for n in due:
                if day == 3 and n == 32:
                    assert answer(n, 'due', wrong(q32))['stage'] == 0
                    assert answer(n, 'open', q32)['stage'] == 1
                else:
                    answer(n, 'due', q1 if n == 1 else q32)
            p.locator('.book-tabs [data-state=due]').click()
            p.locator('[data-review-search]').fill('')
            p.locator('[data-review-search]').blur()
            expect(p.locator('[data-review-count]')).to_have_text('0 题')
            report.append({'day': day, 'due': due, 'listening': correction(1)['review']['stage'],
                           'reading': correction(32)['review']['stage']})
        assert report[-1]['listening'] == report[-1]['reading'] == 5
        assert correction(1)['review']['attempts'] == 7
        assert correction(32)['review']['attempts'] == 8
        # 保存前用户已经按下 Esc，写入成功后列表与侧栏仍要一致。
        enter(33, 'open')
        panel = p.locator('#reading-retry')
        panel.locator('input').first.wait_for(state='attached')
        p.evaluate("""()=>{const request=navigator.locks.request.bind(navigator.locks);
          navigator.locks.request=(name,opts,write)=>request(name,opts,async lock=>{
            await new Promise(resolve=>window.releaseGrade=resolve);
            return write(lock);
          });
        }""")
        p.keyboard.press(data['reading']['keys']['33'])
        panel.locator('button[type=submit]').click()
        p.wait_for_function('()=>!!window.releaseGrade')
        expect(panel.locator('.rr-primary')).to_be_disabled()
        p.keyboard.press('Escape')
        panel.wait_for(state='detached')
        p.evaluate('()=>window.releaseGrade()')
        expect(p.locator('[data-review-count]')).to_have_text('0 题')
        assert correction(33)['done'] and read(KEY)['result'] == score
        assert not errors, errors
        print(width, 'two independent schedules and original grade OK', flush=True)
    except Exception:
        print(width, p.url, errors, p.locator('body').inner_text()[:350], flush=True)
        p.screenshot(path=OUT / f'retry-cycle-{width}-failure.png')
        raise
    finally:
        (OUT / f'retry-cycle-{width}.json').write_text(json.dumps(report, indent=2), 'utf8')
        ctx.close()


if __name__ == '__main__':
    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            for w in WIDTHS:
                check(browser, w)
        finally:
            browser.close()
