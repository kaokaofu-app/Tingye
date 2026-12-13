"""用整套原声核对分篇、断点、原题号与跨卷检索。只连本机，播放器和浏览器均静音。"""
from learning import BASE,context,WIDTHS,OUT,expect,sync_playwright
import json,re
from pathlib import Path
def check(browser,width):
    ctx,p=context(browser,width)
    errors=[];seen=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('request',lambda r:seen.append(r.url))
    q=p.locator
    def shot(item):
        p.wait_for_timeout(55)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1'),item
        p.screenshot(path=OUT/f'timed-{width}-{item}.png')
    def tab():
        if width<=760 and not q('#question-body').is_visible():q('[data-act=jump-question]').click()
    def part():
        return p.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1'))")
    def frame():
        p.wait_for_function('()=>document.querySelector("#studio")&&!document.querySelector("#studio").hidden&&Number(document.querySelector("#seek").max)>2')
    def choose():
        return q('#studio-return [data-act=choose-unit]')
    try:
        p.goto(BASE+'/#bank',wait_until='domcontentloaded')
        expect(q('#duration-filter')).to_be_visible()
        data=p.request.get(BASE+'/api/library?view=study').json()
        actual=[l for l in data if l.get('windows')]
        assert len(actual)==43 and sum(len(l['windows']) for l in actual)==323
        # 按整卷题型筛掉另行提供的短课或 OER；筛选不重复每篇的所有题目。
        q('#type-filter').select_option(actual[0]['type'])
        for limit,expected in ((120,45),(180,186),(300,323)):
            count=sum(1 for l in actual for w in l['windows'] if round(w['end']-w['start'],3)<=limit)
            assert count==expected
            q('#duration-filter').select_option(str(limit))
            expect(q('.bank-total')).to_contain_text(str(count)+' 组')
        q('#duration-filter').select_option('120')
        shot('bank')
        # 选有后续篇目的非首篇，验证原始坐标不会向第一题回退。
        first=q('[data-act="open-lesson"][data-index]:not([data-index="0"])').first
        key=first.get_attribute('data-lesson');num=int(first.get_attribute('data-index'))
        lesson=next(l for l in actual if l['id']==key)
        current=next(w for w in lesson['windows'] if w['from']==num+1)
        start,end=current['start'],current['end']
        first.click();frame()
        seek=q('#seek')
        def near(field,value):
            actual=float(seek.get_attribute(field))
            assert abs(actual-value)<.02,(field,actual,value)
        def in_view():
            near('min',start);near('max',end)
            expect(q('#sentences [data-line]')).to_have_count(current['last']-current['first']+1)
            expect(q('#question-nav .counter')).to_have_text(f"1 / {current['to']-num}")
        in_view();shot('lesson')
        q('#play').click()
        p.wait_for_function("n=>{const a=document.querySelector('#audio');return a.muted&&!a.paused&&a.readyState>=3&&!a.seeking&&a.currentTime>=n}",arg=start+.06)
        p.evaluate("e=>document.querySelector('#audio').currentTime=e-.24",end)
        p.wait_for_function("e=>{const a=document.querySelector('#audio');return a.paused&&Math.abs(a.currentTime-e)<.12}",arg=end)
        q('#play').click()
        p.wait_for_function("s=>{const a=document.querySelector('#audio');return a.muted&&!a.paused&&a.currentTime>=s-.02&&a.currentTime<=s+2}",arg=start)
        q('#play').click();tab()
        # 拖到尾句时原文自动跟题会选到本篇末题。明确从首题作答，不能把已选的答案错记到相邻题。
        while q('#question-nav [data-act=prev-q]').is_enabled():q('#question-nav [data-act=prev-q]').click()
        in_view()
        for i in range(num,current['to']):
            a=lesson['questions'][i]['answer']
            q(f'#question-body [data-option="{a}"]').click()
            if i==num:
                # 页面隐藏/刷新后草稿和坐标必须同步恢复。
                p.reload(wait_until='domcontentloaded');frame();in_view();tab()
                assert part()['prefs']['lastUnit']=={'id':key,'from':num+1}
                assert part()['lessons'][key]['index']==i
                expect(q(f'#question-body [data-option="{a}"]')).to_have_attribute('aria-pressed','true')
            q('#question-actions [data-act=submit]').click()
            expect(q('#question-body .answer-review strong')).to_contain_text('答对')
            if i+1<current['to']:q('#question-actions [data-act=next-q]').click()
        q('#question-actions [data-act=summary]').click()
        expect(q('#dialog-body [data-act=summary-q]').first).to_contain_text(str(num+1)+' · 对')
        if current['to']<25:
            q('#dialog-body [data-act=switch-unit]').click()
            near('min',lesson['windows'][lesson['windows'].index(current)+1]['start'])
        else:q('#dialog [data-act=close-dialog]').click()
        choose().click()
        expect(q('.unit-option[aria-current]')).to_have_count(1)
        shot('choose')
        q('[data-act=switch-unit]:not([data-index])').click()
        near('min',0)
        expect(q('#question-nav .counter')).to_contain_text(' / 25')
        p.goto(BASE+'/#progress')
        expect(q('.listen-history')).to_contain_text('答对')
        q('.listen-history button').first.click()
        expect(q('#studio')).to_be_visible()
        p.goto(BASE+'/#bank')
        # 刷新后筛选条件已清空，检索不依赖上次练习使用的筛选器。
        expect(q('#duration-filter')).to_have_value('0')
        q('[data-act=search-examples]').click()
        field=q('#examples-panel input');field.fill('enviroment')
        q('[data-suggestion=environment]').click()
        expect(q('.original-example mark').first).to_have_text(re.compile('environment',re.I))
        field.fill('take care of')
        # 语料里用的是 taken / taking 等实际词形，不将词典原形冒充听到的原文。
        expect(q('.original-example mark').first).to_have_text(re.compile(r'\b(?:take[ns]?|taking|took) care of',re.I))
        expect(q('.original-example')).to_have_count(4)
        picked=q('.original-example p').first.inner_text()
        shot('examples')
        q('[data-preview="0"]').click()
        expect(q('[data-preview="0"]')).to_have_attribute('aria-pressed','true')
        p.wait_for_timeout(300)
        q('[data-jump-example="0"]').click()
        frame()
        expect(q('#sentences .current .en')).to_have_text(picked)
        assert not any('enviroment' in s or 'take%20care' in s for s in seen)
        assert not errors,errors
        print(width,'OK',key,num+1,current['to'],'duration, resume, answer, next, original, examples',flush=True)
    except BaseException:
        p.screenshot(path=OUT/f'error-{width}.png')
        print('media',p.locator('#audio').evaluate('a=>[a.currentTime,a.paused,a.readyState,a.seeking]'),flush=True)
        print(width,p.url,errors,p.locator('body').inner_text()[:230],flush=True)
        raise
    finally:ctx.close()
if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in WIDTHS:check(browser,width)
        finally:browser.close()
