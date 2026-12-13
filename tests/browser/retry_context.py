"""本机 Edge 检查错题来源、浏览器历史、多窗口和无法保存时的恢复。"""
from learning import BASE, KEY, OUT, PAPER, WIDTHS, context
from playwright.sync_api import sync_playwright, expect


def read(page, key):
    return page.evaluate('k=>JSON.parse(localStorage.getItem(k))', key)


def go(page, route):
    if page.locator('#mobile-menu').is_visible():
        page.locator('#mobile-menu').click()
    page.locator(f'.nav-item[href="#{route}"]:visible').first.click()


def blind(page, n):
    expect(page.locator('#studio:not([hidden]) .q-kicker b')).to_have_text(f'Q{n:02}')
    expect(page.locator('[data-option]').first).to_be_visible()
    expect(page.locator('#question-nav [data-act=back-mistakes]')).to_be_visible()
    assert not page.locator('#question-nav [data-act=next-q],.answer-review,.evidence-tag').count()
    assert 'reviewQuestion' not in page.url and 'paperAction' not in page.url
    expect(page.locator('#rail-progress')).to_have_text(f'错题本 · 第 {n} 题')
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')


def reopen(page, n):
    page.locator('[data-review-search]').fill(f'第 {n} 题')
    expect(page.locator('[data-review-count]')).to_have_text('1 题')
    page.locator('.book-row [data-practice]').click()
    blind(page, n)


def submit(page, index):
    page.locator('[data-option]').nth(index).click()
    page.locator('[data-act=submit]').click()


def answered(page):
    expect(page.locator('.answer-review')).to_be_visible()
    expect(page.locator('.answer-review strong')).to_have_text('答对了')


def correction(page):
    return read(page, f'tingye.correction.{PAPER}.listening.2')


def first_study(page):
    rows = read(page, 'tingye.study.v1')['lessons'].values()
    result = [v for row in rows for v in row.get('answers', {}).values()]
    assert len(result) == 1
    return result[0]


def parallel(page, path):
    other = page.context.new_page()
    other.set_default_timeout(8500)
    other.goto(BASE + '/#' + path)
    return other


def paper(page, width):
    data = page.context.request.get(BASE + '/api/papers/' + PAPER).json()
    correct = ord(data['listening']['keys']['2']) - 65
    page.goto(BASE + '/practice/index.html?paper=' + PAPER)
    page.get_by_role('button', name='交卷并查看结果', exact=True).click()
    page.get_by_role('button', name='确认交卷', exact=True).click()
    page.locator('#report').wait_for()
    grade = read(page, KEY)['result']
    page.locator('#q1 .review-tools a[href*="paperAction=evidence"]').click()
    expect(page.locator('#studio:not([hidden]) .q-kicker b')).to_have_text('Q01')
    if width > 760:
        page.locator('#reading-settings summary').click()
        page.locator('[data-reading=text-only]').click()
        expect(page.locator('#question-card')).to_be_hidden()

    # 旧版本把 Q1 依据留在网址里，Q2 重载会切到 Q1 并显示正确答案。
    go(page, 'mistakes')
    reopen(page, 2)
    page.reload()
    blind(page, 2)
    assert read(page, 'tingye.study.v1')['prefs'].get('transcriptOnly', False) == (width > 760)
    page.screenshot(path=OUT / f'retry-context-{width}.png')
    other = parallel(page, 'mistakes')
    reopen(other, 2)
    other.reload()
    blind(other, 2)
    submit(page, correct)
    answered(page)
    row = correction(page)
    assert row['done'] and row['review']['stage'] == 1
    submit(other, (correct + 1) % 4)
    expect(other.locator('#toast')).to_contain_text('在别处更新')
    assert correction(other) == row and read(other, KEY)['result'] == grade
    other.close()
    page.reload()
    answered(page)
    page.locator('[data-act=back-mistakes]').click()
    page.locator('[data-review-search]').wait_for()
    page.go_back()
    answered(page)
    page.go_forward()
    page.locator('[data-review-search]').wait_for()
    page.go_back()
    answered(page)
    page.locator('#studio-return [data-act=go-exam]').click()
    page.locator('#report').wait_for()
    assert page.url.endswith('paper=' + PAPER + '#q2'), page.url
    assert read(page, KEY)['result'] == grade
    assert correction(page) == row
    if width > 760:
        page.goto(BASE + '/#studio')
        page.locator('#studio:not([hidden]) .q-kicker').wait_for(state='attached')
        expect(page.locator('#question-card')).to_be_hidden()


def lesson(page, width):
    # 此例使用本机的 2020 年新闻片段。原卷与片段共享题目，只有一份订正记录。
    page.goto(BASE + '/#studio')
    if width <= 760:
        page.locator('[data-act=jump-question]').click()
    expect(page.locator('.q-kicker b')).to_have_text('Q01')
    submit(page, 0)
    page.locator('.answer-review').wait_for()
    correct = int(page.locator('[data-option].correct').get_attribute('data-option'))
    assert correct != 0
    original = first_study(page)
    go(page, 'mistakes')
    reopen(page, 1)
    page.reload()
    blind(page, 1)
    other = parallel(page, 'mistakes')
    reopen(other, 1)

    # 刻意占用同名学习锁，验证等待失败时保留所选答案，原记录不动。
    other.evaluate("""async()=>new Promise(resolve=>{
      navigator.locks.request('tingye.study.v1',()=>new Promise(unlock=>{
        window.release=unlock;resolve();
      }));
    })""")
    submit(page, correct)
    expect(page.locator('#toast')).to_contain_text('另一页正在保存')
    assert first_study(page) == original
    other.evaluate('async()=>{window.release();await navigator.locks.request("tingye.study.v1",()=>{});}')
    # 只阻断新作答的落盘，不能让之后的切页或自动保存把未确认的作答重新写回。
    page.evaluate("""()=>{const set=Storage.prototype.setItem;
      window.restoreStorage=()=>Storage.prototype.setItem=set;
      Storage.prototype.setItem=function(k,v){
        if(k==='tingye.study.v1' && Object.values(JSON.parse(v).lessons)
          .some(l=>Object.values(l.answers||{}).some(a=>a.attempts>1)))throw new DOMException('quota','QuotaExceededError');
        return set.call(this,k,v);
      };
    }""")
    page.locator('[data-act=submit]').click()
    expect(page.locator('#toast')).to_contain_text('没有保存')
    assert first_study(page) == original
    expect(page.locator('[data-option]').nth(correct)).to_have_attribute('aria-pressed', 'true')
    page.evaluate('()=>window.restoreStorage()')
    page.locator('[data-act=submit]').click()
    answered(page)
    updated = first_study(page)
    assert updated['review']['stage'] == 1 and updated['attempts'] == 2
    submit(other, 0)
    expect(other.locator('#toast')).to_contain_text('在别处更新')
    assert first_study(other) == updated
    other.close()


def shared(page, width):
    # 这份第三套与第一套共用原声。重练一题不能在第一套里创建一次作答或一条错题。
    original = 'cet6-2025-12-3'
    source = 'cet6-2025-12-1'
    data = page.context.request.get(BASE + '/api/papers/' + original).json()
    assert data['listening']['materialPaper'] == source
    correct = page.context.request.get(BASE + '/api/library/' + source + '-full').json()['questions'][0]['answer']
    page.goto(BASE + '/practice/index.html?paper=' + original)
    page.get_by_role('button', name='交卷并查看结果', exact=True).click()
    page.get_by_role('button', name='确认交卷', exact=True).click()
    page.locator('#report').wait_for()
    page.locator('#q1 .review-tools a[href*="paperAction=evidence"]').click()
    expect(page.locator('#record-title')).to_contain_text('六级第三套 · 共用听力')
    go(page, 'mistakes')
    reopen(page, 1)
    page.reload()
    blind(page, 1)
    expect(page.locator('#record-title')).to_contain_text('六级第三套 · 共用听力')
    submit(page, correct)
    answered(page)
    assert read(page, f'tingye.correction.{original}.listening.1')['done']
    assert read(page, f'tingye.correction.{source}.listening.1') is None
    assert read(page, f'tingye.paper.{source}.attempt') is None
    assert not read(page, 'tingye.study.v1')['lessons'][source + '-full']['answers']
    page.locator('#studio-return [data-act=go-exam]').click()
    page.locator('#report').wait_for()
    assert page.url.endswith('paper=' + original + '#q1'), page.url


def mock(page, width):
    # 真实模考、首次作答、重练与成绩复盘各有独立的来源。重载不能把最新草稿当成本场成绩。
    recording = PAPER + '-full'
    key = 'tingye.exam.result.v1.' + recording
    page.goto(BASE + '/#exam')
    page.locator('[data-exam-pick]').select_option(recording)
    click = lambda action: page.locator(f'[data-exam-action="{action}"]:visible').first.click()
    click('start')
    page.locator('[data-exam-question="0"] label').first.click()
    if width <= 760:
        click('open-card')
    click('submit')
    click('confirm')
    page.locator('[data-exam-phase=done]').wait_for()
    initial = read(page, key)
    assert initial['choices'][0] == 0
    page.locator('.exam-result-row [data-exam-action=review][data-index="0"]').click()
    expect(page.locator('.answer-review strong')).to_contain_text('你选了 A')
    page.locator('#study-tools summary').click()
    page.locator('[data-act=retry-question]').click()
    page.reload()
    expect(page.locator('[data-option]').first).to_be_visible()
    assert not page.locator('.answer-review').count()
    submit(page, 2)
    answered(page)
    assert read(page, key) == initial
    page.reload()
    expect(page.locator('.answer-review strong')).to_contain_text('你选了 A')
    page.locator('#studio-return [data-act=go-exam]').click()
    page.locator('[data-exam-phase=done]').wait_for()
    expect(page.locator('[data-exam-pick]')).to_have_value(recording)
    assert read(page, key) == initial
    go(page, 'mistakes')
    page.locator('.book-tabs [data-state=done]').click()
    expect(page.locator('[data-review-count]')).to_have_text('1 题')


def check(browser, width, test):
    ctx, page = context(browser, width)
    errors = []
    ctx.on('page', lambda p: p.on('pageerror', lambda e: errors.append(str(e))))
    page.on('pageerror', lambda e: errors.append(str(e)))
    try:
        test(page, width)
        assert not errors, errors
        print(width, test.__name__, 'review contexts OK', flush=True)
    except Exception:
        print(width, page.url, errors, page.locator('body').inner_text()[:350], flush=True)
        page.screenshot(path=OUT / f'retry-{test.__name__}-{width}-failure.png')
        raise
    finally:
        ctx.close()


if __name__ == '__main__':
    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            for w in WIDTHS:
                for case in [shared, mock, paper, lesson]:
                    check(browser, w, case)
        finally:
            browser.close()
