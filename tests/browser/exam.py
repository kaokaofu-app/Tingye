"""跨标签接力及定时交卷。强制静音的沙箱浏览器中播放本地原声，不会连接外部服务。"""
import time
from learning import BASE,OUT,WIDTHS,context
from playwright.sync_api import sync_playwright,expect

def run(browser,width):
    ctx,p=context(browser,width)
    failures=[]
    ctx.on('page',lambda page:page.on('pageerror',lambda e:failures.append(str(e))))
    p.on('pageerror',lambda e:failures.append(str(e)))
    def sound(page):
        page.add_init_script("""window.checkedAudio=[];
          const NativeAudio=window.Audio;
          window.Audio=function(...args) {
            const a=new NativeAudio(...args);a.muted=true;checkedAudio.push(a);return a;
          }""")
    def state(page):
        return page.evaluate("JSON.parse(localStorage.getItem('tingye.exam.v1'))")
    def active(page):
        page.wait_for_function("()=>checkedAudio.some(a=>a.muted&&!a.paused&&a.currentTime>.06)")
        expect(page.locator('[data-exam-phase=active]')).to_be_visible()
        assert not page.locator('[data-act=ask-ai]:visible').count()
        assert not page.locator('[data-act=settings]:visible').count()
    def click(page,action):
        page.locator(f'[data-exam-action="{action}"]:visible').first.click()
    def confirm(page):
        if width<=760:click(page,'open-card')
        click(page,'submit')
        expect(page.locator('[data-exam-confirm-copy]')).to_contain_text('24 题未作答')
        click(page,'confirm')
        expect(page.locator('[data-exam-phase=done]')).to_be_visible()
    try:
        sound(p)
        p.goto(BASE+'/#exam')
        p.locator('[data-exam-pick]').select_option('cet4-2021-12-1-full')
        click(p,'track')
        expect(p.locator('[data-exam-art-focus]')).to_contain_text('Section')
        click(p,'start')
        active(p)
        first=state(p)
        assert first['startedAt'] and first['endsAt']>first['startedAt']
        assert p.locator('.listening-material').count()==8
        assert p.locator('#exam-q-2').evaluate("el=>el.previousElementSibling.matches('.listening-material') || el.previousElementSibling.previousElementSibling.matches('.listening-material')")
        p.locator('[data-exam-question="0"] label').nth(0).click()
        click(p,'flag')
        p.screenshot(path=OUT/f'active-{width}.png')
        assert state(p)['flags'][0] and state(p)['choices'][0]==0
        # 新标签必须先接管，不能两份录音同时播放或覆盖一题。
        b=ctx.new_page()
        sound(b);b.set_default_timeout(8500)
        b.goto(BASE+'/#progress')
        expect(b.locator('[data-exam-phase=active]')).to_be_visible()
        expect(b.locator('[data-exam-choice="0"]').first).to_be_disabled()
        click(b,'resume')
        active(b)
        p.wait_for_function("()=>checkedAudio.every(a=>a.paused)")
        expect(p.locator('[data-exam-choice="0"]').first).to_be_disabled()
        assert state(b)['startedAt']==first['startedAt']
        b.locator('[data-exam-question="0"] label').nth(2).click()
        assert state(b)['choices'][0]==2
        confirm(b)
        expect(p.locator('[data-exam-phase=done]')).to_be_visible()
        b.screenshot(path=OUT/f'results-{width}.png')
        assert state(b)['status']=='done'
        assert state(b)['choices'][0]==2 and state(b)['flags'][0]
        assert b.evaluate('checkedAudio.every(a=>a.paused)')
        b.locator('[data-result-filter="blank"]').click()
        expect(b.locator('[data-result-state="blank"]:visible')).to_have_count(24)
        b.locator('.exam-result-row:visible [data-exam-action="review"]').first.click()
        expect(b.locator('#question-body .answer-review')).to_be_visible()
        assert b.evaluate("JSON.parse(localStorage.getItem('tingye.exam.result.v1.cet4-2021-12-1-full')).choices[0]")==2
        b.goto(BASE+'/#progress')
        expect(b.get_by_text('听力模考表现',exact=True)).to_be_visible()
        assert not failures,failures
        print(width,'active, transfer, flags, grade and review OK')
        # 使用本次测试账号保存的真实考卷，将测试时钟设到交卷前，不改系统时间。
        b.close()
        p.locator('[data-exam-action=prepare]').click()
        click(p,'start')
        active(p)
        p.evaluate("""()=>{const real=Date.now.bind(Date);
          const ends=JSON.parse(localStorage.getItem('tingye.exam.v1')).endsAt;
          const shift=ends-real()+350; Date.now=()=>real()+shift}""")
        expect(p.locator('[data-exam-phase=done]')).to_be_visible()
        assert state(p)['reason']=='time'
        assert p.evaluate('checkedAudio.every(a=>a.paused)')
        assert not failures,failures
        print(width,'time limit auto-submit OK')
    except Exception:
        print('error',width,p.url,failures)
        for i,page in enumerate(ctx.pages):page.screenshot(path=OUT/f'fail-{width}-{i}.png')
        raise
    finally:ctx.close()
with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
    try:
        for width in WIDTHS:run(browser,width)
    finally:browser.close()
