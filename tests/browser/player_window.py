"""本机 Edge 静音联调。python tests/browser/player_window.py http://127.0.0.1:18836 <报告目录> [1366 390]"""
import json
from playwright.sync_api import expect, sync_playwright
from listening import BASE, OUT, WIDTHS, SETUP

ID='cet4-2021-12-2-full'

def entry(p):
    p.goto(BASE+'/#bank',wait_until='domcontentloaded')
    p.locator('#library-search').fill('2021年12月 四级 第二套 听力 Q3')
    p.locator(f'#bank-items [data-act=open-lesson][data-lesson="{ID}"]').first.click()
    expect(p.locator('#studio')).to_be_visible()
    expect(p.locator('#seek')).to_have_attribute('max','248.98')
    return p.locator('#seek').evaluate('el=>[Number(el.min),Number(el.max)]')

def check(browser,width):
    phone=width<600
    ctx=browser.new_context(viewport={'width':width,'height':720 if phone else 850},is_mobile=phone,has_touch=phone,locale='zh-CN')
    ctx.add_init_script(SETUP)
    ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(BASE+'/') and '/api/explain' not in r.request.url else r.abort())
    p=ctx.new_page()
    p.set_default_timeout(6500)
    errors=[]
    p.on('pageerror',lambda ex:errors.append(str(ex)))
    loc=p.locator
    def click(selector):
        if phone:loc(selector).tap()
        else:loc(selector).click()
    def move(selector,time):
        loc(selector).evaluate("""(e,t)=>{e.value=String(t);e.dispatchEvent(new Event('input',{bubbles:true}));}""",time)
    def position():
        return loc('#audio').evaluate('a=>a.currentTime')
    def sounding():
        p.wait_for_function('()=>{const a=document.querySelector("#audio");return a.muted&&!a.paused&&a.readyState>=2&&!a.seeking}')
    def stopped():
        p.wait_for_function('()=>{const a=document.querySelector("#audio");return a.paused&&!a.seeking}')
    def switch(index):
        click('[data-act=choose-unit]:visible')
        click('[data-act="switch-unit"]'+(f'[data-index="{index}"]' if index is not None else ':not([data-index])'))
        expect(loc('#dialog')).not_to_be_visible()
    try:
        lower,upper=entry(p)
        assert lower>100
        # 先定位以后才首次加载 MP3；不能从整卷的零秒播放。
        move('#seek',upper-.9)
        click('#play');sounding()
        assert upper-.98<=position()<=upper+.1,position()
        stopped()
        assert abs(position()-upper)<.03,position()
        click('#play');sounding();assert lower<=position()<lower+1
        click('#play');stopped()
        report={'first':lower,'end':upper}
        # 本句训练尚未选完区间时也不能滑到下一篇，随后保存的区间在换篇后只隐藏。
        loc('#listen-mode').select_option('intensive')
        s='#listening-session '
        loc(s+'summary').last.click()
        click(s+'[data-do=mark]')
        move('[data-ls=progress]',upper-.8)
        click(s+'[data-do=toggle]');sounding();stopped()
        assert abs(position()-upper)<.03,position()
        click(s+'[data-do=mark]');sounding()
        click(s+'[data-do=toggle]');stopped()
        click(s+'[data-do=exit]')
        expect(loc('#listen-mode')).to_have_value('reading')
        marks='tingye.intensive.v1.ab.'+ID
        stored=p.evaluate('k=>JSON.parse(localStorage.getItem(k))',marks)
        assert len(stored)==1 and stored[0]['start']>=lower and stored[0]['end']==upper,stored
        report['range']=stored[0]
        switch(4)
        expect(loc('#seek')).to_have_attribute('min','264.59')
        loc('#listen-mode').select_option('intensive')
        expect(loc('[data-ls=history]')).to_be_disabled()
        click(s+'[data-do=exit]')
        switch(2)
        loc('#listen-mode').select_option('intensive')
        expect(loc('[data-ls=history]')).to_be_enabled()
        click(s+'[data-do=exit]')
        for mode in ['blind','choice','cloze','dictation']:
            loc('#listen-mode').select_option(mode)
            d='dialog.ld-dialog '
            if mode=='dictation':click(d+'[data-do=start]')
            click(d+'[data-do=play]');sounding()
            assert lower<=position()<upper,(mode,position())
            if mode=='dictation':
                # 只拒绝当前上下文内的听写写入，其他课程偏好和浏览器真实存储均不受影响。
                p.evaluate("""()=>{
                  const original=Storage.prototype.setItem;
                  window.allowDraft=()=>{Storage.prototype.setItem=original};
                  Storage.prototype.setItem=function(k,v){
                    if(k.startsWith('tingye.drills.dictation.')){
                      window.blockedKey=k;
                      throw new DOMException('quota','QuotaExceededError');
                    }
                    return original.call(this,k,v);
                  };
                }""")
                loc(d+'[data-text]').fill('An unsaved sentence')
                expect(loc(d+'.ld-unsaved')).to_be_visible()
            click(d+'[data-do=close]');stopped()
        for index,expected in [(4,''),(2,'An unsaved sentence')]:
            switch(index)
            loc('#listen-mode').select_option('dictation')
            click(d+'[data-do=start]')
            expect(loc(d+'[data-text]')).to_have_value(expected)
            if expected:
                expect(loc(d+'.ld-unsaved')).to_be_visible()
                # 模拟另一个标签页写入新版本，重试不能静默覆盖它。
                p.evaluate("""()=>{allowDraft();window.prior=localStorage.getItem(blockedKey);
                  localStorage.setItem(blockedKey,JSON.stringify({text:'Draft from another tab'}))}""")
                click(d+'[data-do=save]')
                expect(loc(d+'.ld-unsaved')).to_contain_text('更新')
                expect(loc(d+'[data-text]')).to_have_value(expected)
                assert p.evaluate('JSON.parse(localStorage.getItem(blockedKey)).text')=='Draft from another tab'
                p.evaluate('prior===null?localStorage.removeItem(blockedKey):localStorage.setItem(blockedKey,prior)')
                click(d+'[data-do=save]')
                expect(loc(d+'.ld-unsaved')).not_to_be_visible()
                assert p.evaluate("""()=>Object.keys(localStorage).some(k=>k.startsWith('tingye.drills.dictation.')&&
                  JSON.parse(localStorage.getItem(k)).text==='An unsaved sentence')""")
            else:expect(loc(d+'.ld-unsaved')).not_to_be_visible()
            click(d+'[data-do=close]')
        report['restoredDraft']=True
        switch(None)
        expect(loc('#seek')).to_have_attribute('min','0')
        assert float(loc('#seek').get_attribute('max'))>upper
        stopped()
        assert p.evaluate('k=>JSON.parse(localStorage.getItem(k))',marks)==stored
        assert not errors,errors
        report['media']=p.evaluate('mediaQA')
        assert report['media']['microphone']==0
        (OUT/f'player-window-{width}.json').write_text(json.dumps(report,indent=2),'utf8')
        print(width,'window, first start, repeat, pending B, drills and restore OK',report,flush=True)
    except Exception:
        p.screenshot(path=OUT/f'player-window-failed-{width}.png')
        raise
    finally:
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as runtime:
        browser=runtime.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in WIDTHS:check(browser,width)
        finally:
            browser.close()
