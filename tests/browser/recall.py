"""同一套生词先从原音练拼写，再检查复习间隔和不计分加练。"""
from learning import BASE,OUT,WIDTHS,context,expect,sync_playwright

def run(browser,w):
    ctx,p=context(browser,w)
    errors=[]
    p.on('pageerror',lambda exc:errors.append(str(exc)))
    try:
        p.goto(BASE+'/#vocab')
        loc=p.locator
        loc('[data-wb=new]').first.wait_for()
        # 只在隔离的浏览器装入原库中的原句引用，实际网络请求取句与播放。
        p.evaluate("""()=>{
          const data={words:{pickle:{term:'pickle',meaning:'困境',lessonId:'ubc-bank-email',lineId:'s01',at:1},
            'remote work':{term:'remote work',meaning:'居家办公',at:2},
            'layer 2':{term:'layer 2',meaning:'第二层\\n网络术语',at:3}}};
          localStorage.setItem('tingye.study.v1',JSON.stringify(data));
        }""")
        p.reload()
        def review_state():return p.evaluate("""()=>JSON.parse(localStorage.getItem('tingye.study.v1')).words""")
        def snap(tag):
            assert p.evaluate("document.getElementById('dialog').scrollWidth<=document.getElementById('dialog').clientWidth+1")
            p.screenshot(path=OUT/f'{w}-{tag}.png')
        loc('[data-wb=spell]').click()
        expect(loc('.wb-blank')).to_have_count(1)
        assert 'pickle' not in loc('.wb-card').inner_text().lower()
        loc('[data-replay] button').click()
        expect(loc('[data-replay] button')).to_have_attribute('aria-pressed','true')
        field=loc('.wb-spell input')
        field.fill('pickel')
        snap('clue')
        field.press('Enter')
        expect(loc('.wb-card h3')).to_have_text('pickle')
        expect(loc('.wb-result')).to_contain_text('pickel')
        assert 'review' not in review_state()['pickle']
        snap('feedback')
        loc('[data-rating="1"]').click()
        expect(loc('.wb-clue')).to_have_text('居家办公')
        field.fill('Remote   work')
        field.press('Enter')
        expect(loc('.wb-result')).to_have_text('拼写正确')
        loc('[data-rating="3"]').click()
        expect(loc('.wb-clue')).to_contain_text('网络术语')
        field.press_sequentially('layer 2')
        expect(field).to_have_value('layer 2')
        loc('[data-giveup]').click()
        loc('[data-rating="2"]').click()
        expect(loc('.wb-done')).to_contain_text('1 / 3')
        state=review_state()
        assert all('dueAt' in word['review'] for word in state.values())
        p.keyboard.press('Escape')
        loc('[data-wb=spell]').click()
        for _ in range(3):
            loc('[data-giveup]').click()
            loc('[data-next]').click()
        expect(loc('.wb-done')).to_contain_text('原复习时间不变')
        assert state==review_state() and not errors,errors
        print(w,'recall ok')
    finally:ctx.close()

if __name__=='__main__':
    with sync_playwright() as playwright:
        browser=playwright.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for width in WIDTHS:run(browser,width)
        browser.close()
