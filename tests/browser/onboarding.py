"""首次试听、回访、跨标签订正。用临时浏览器和真实题库，始终禁用对外请求与外放。"""
from learning import BASE,OUT,WIDTHS,context,expect,sync_playwright

def check(browser,width):
    ctx,page=context(browser,width)
    failed=[]
    traffic=[]
    page.on('pageerror',lambda e:failed.append(str(e)))
    page.on('request',lambda r:traffic.append(r.url.removeprefix(BASE)))
    def question(p):
        p.locator('#studio:not([hidden]) .q-prompt').wait_for(state='attached')
        # 竖屏先显示原文。由用户点“题目”切换到答题面板后，题干才可见。
        if width<=760 and not p.locator('[data-option]').first.is_visible():
            p.locator('[data-act=jump-question]').click()
        expect(p.locator('.q-prompt')).to_be_visible()
    def badge(p,n):
        expect(p.locator('#nav a[href="#mistakes"]')).to_have_attribute('aria-label','错题本'+(' '+str(n) if n else ''))
    try:
        page.goto(BASE+'/')
        expect(page.locator('.listen-shortcut')).to_contain_text('先听两题')
        search=page.locator('.archive-search input')
        search.fill('2021年12月 CET-4 第一套')
        expect(page.locator('.volume-link')).to_have_count(1)
        assert page.locator('.resume-paper').get_attribute('href')==page.locator('.volume-link').get_attribute('href')
        search.fill('不匹配的年份')
        expect(page.locator('.volume-link,.resume-paper')).to_have_count(0)
        expect(page.locator('.archive-resume')).to_contain_text('没有匹配')
        page.locator('[data-reset]').click()
        expect(page.locator('.volume-link')).to_have_count(72)
        assert not any(u.startswith('/api/library') for u in traffic),traffic
        with page.expect_response(lambda r:'/api/library/cet4-2020-12-1-n1' in r.url) as r:
            page.locator('.listen-shortcut').click()
        lesson=r.value.json()
        assert len(lesson['questions'])==2 and 89<lesson['audio']['duration']<92
        page.locator('#play').click()
        page.wait_for_function("()=>{const a=document.querySelector('#audio');return a.muted&&!a.paused&&a.currentTime>0.3}")
        page.locator('#play').click()
        question(page)
        answer=lesson['questions'][0]['answer']
        page.locator('[data-option]').nth((answer+1)%4).click()
        page.locator('[data-act=submit]').click()
        page.locator('.answer-review').wait_for()
        badge(page,1)
        page.locator('#seek').evaluate("""el=>{el.value='22.25';el.dispatchEvent(new Event('input',{bubbles:true}));el.dispatchEvent(new Event('change',{bubbles:true}))}""")
        page.wait_for_function("()=>Math.abs(document.querySelector('#audio').currentTime-22.25)<.1")
        page.goto(BASE+'/#papers')
        expect(page.locator('.listen-shortcut')).to_contain_text('00:22')
        traffic.clear()
        with page.expect_response(lambda r:'/api/library?view=grading' in r.url) as compact:
            page.reload()
        grading=compact.value.json()
        assert all(set(item)<=set(('id','questions','parentPaperId')) and
                   all(set(q)=={'id','answer','optionCount'} and 0<=q['answer']<q['optionCount'] for q in item['questions']) for item in grading)
        badge(page,1)
        assert [url for url in traffic if url.startswith('/api/library')]==['/api/library?view=grading'],traffic
        expect(page.locator('.listen-shortcut')).to_contain_text('继续精听')
        if width>=1100:
            page.locator('#nav a[href="#bank"]').focus()
        second=ctx.new_page()
        second.on('pageerror',lambda e:failed.append(str(e)))
        second.goto(BASE+'/#mistakes')
        expect(second.locator('.book-row')).to_have_count(1)
        second.locator('[data-first]').click()
        question(second)
        second.locator('[data-option]').nth(answer).click()
        second.locator('[data-act=submit]').click()
        second.locator('.answer-review').wait_for()
        badge(second,0)
        badge(page,0)
        if width>=1100:
            assert page.evaluate("document.activeElement.getAttribute('href')")== '#bank'
        second.close()
        page.locator('.listen-shortcut').click()
        question(page)
        expect(page.locator('.answer-review')).to_contain_text('答对')
        # 早期备份可能用十二项的统一上限存储了四选一的无效索引。校验整卷和题组两条路径。
        page.goto(BASE+'/#papers')
        damaged={'answers':{'q1':{'selected':11,'attempts':1,'firstWrong':11}},'drafts':{'q2':11},'notes':{'s1':'旧笔记'}}
        page.evaluate("""d=>localStorage.setItem('tingye.study.v1',JSON.stringify({
          lessons:{'cet4-2020-12-1-n1':d,'cet4-2020-12-1-full':{answers:d.answers}},lastLesson:'cet4-2020-12-1-n1'
        }))""",damaged)
        with page.expect_response(lambda r:'/api/library?view=grading' in r.url):
            page.reload()
        badge(page,0)
        page.locator('.listen-shortcut').click()
        question(page)
        expect(page.locator('.answer-review')).to_have_count(0)
        expect(page.locator('[data-act=submit]')).to_be_disabled()
        page.locator('[data-act=next-q]').click()
        expect(page.locator('[data-act=submit]')).to_be_disabled()
        page.goto(BASE+'/#mistakes')
        expect(page.locator('.book-row')).to_have_count(0)
        local=page.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1')).lessons['cet4-2020-12-1-n1']")
        assert all(local[k]==v for k,v in damaged.items()),local
        assert not failed,failed
        print(width,'starter, real wrong answer, compact badge, cross-tab redo, invalid legacy choices OK',flush=True)
    except Exception:
        print(width,page.url,failed,traffic[-12:],flush=True)
        page.screenshot(path=OUT/f'onboard-error-{width}.png')
        raise
    finally:
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as runtime:
        browser=runtime.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for w in WIDTHS:check(browser,w)
        finally:browser.close()
