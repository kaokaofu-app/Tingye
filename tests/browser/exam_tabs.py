"""真实标签页对照。模拟配额故障时，旧编辑器和旧考场不能覆盖新答卷。"""
from learning import BASE,OUT,context,WIDTHS
from playwright.sync_api import sync_playwright,expect



def run(browser,width):
    ctx,p=context(browser,width)
    errors=[]
    def page(route,existing=None):
        x=existing or ctx.new_page()
        x.on('pageerror',lambda error:errors.append(str(error)))
        x.set_default_timeout(10000)
        x.add_init_script("""window.checkedAudio=[];
            const Old=window.Audio;
            window.Audio=function(){const a=new Old();a.muted=true;checkedAudio.push(a);return a}""")
        x.goto(BASE+'/#'+route)
        return x
    def note(x):
        if not x.locator('[data-act=notes]').is_visible(): x.locator('#study-tools summary').click()
        x.locator('[data-act=notes]').click()
        expect(x.locator('#line-note')).to_be_visible()
    def stored(x):
        return x.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1')).lessons")
    def save(x):
        x.locator('#note-form [type=submit]').click()
    def pick(x,n,i):
        x.locator(f'[data-exam-question="{n}"] label').nth(i).click()
    def deny(x):
        x.evaluate("""()=>{const orig=Storage.prototype.setItem;
          Storage.prototype.setItem=function(k,v){
            if(k==='tingye.exam.v1')throw new DOMException('quota','QuotaExceededError');
            return orig.call(this,k,v)};
          window.restore=()=>{Storage.prototype.setItem=orig};
        }""")
    try:
        a=page('studio',p)
        b=page('studio')
        for who,s in [(a,'听清主语'),(b,'复查最后一句')]:
            who.locator('#studio:not([hidden]) .q-prompt').wait_for(state='attached')
            note(who)
            who.locator('#line-note').fill(s)
        save(a)
        expect(a.locator('#line-note')).not_to_be_visible()
        save(b)
        expect(b.locator('#note-form [role=alert]')).to_contain_text('另一页已更新')
        expect(b.locator('#line-note')).to_have_value('复查最后一句')
        assert '听清主语' in str(stored(a)) and '复查最后一句' not in str(stored(a))
        b.screenshot(path=OUT/f'{width}-conflict.png')
        b.get_by_role('button',name='合并两份').click()
        expect(b.locator('#line-note')).to_have_value('听清主语\n复查最后一句')
        save(b)
        expect(b.locator('#line-note')).not_to_be_visible()
        assert '复查最后一句' in str(stored(a))
        b.close()
        a.goto(BASE+'/#exam')
        b=page('exam')
        v,c=page('vocab'),page('papers')
        v.locator('[data-wb=new]').first.wait_for()
        c.locator('.volume-link').first.wait_for()
        a.locator('[data-exam-action=start]').click()
        # play() 调用会先改变 paused，真正开考必须等到首个 playing 事件和首笔计时已落盘。
        # 开考前存储失败的分支另由 exam_overlap 检查，这里模拟开考后的配额故障。
        a.wait_for_function("""()=>checkedAudio.some(a=>a.muted&&!a.paused&&a.currentTime>0)
            &&JSON.parse(localStorage.getItem('tingye.exam.v1'))?.startedAt>0""")
        for tab in [b,v,c]:
            expect(tab.locator('body')).to_have_attribute('data-route','exam')
            expect(tab.locator('[data-exam-action=resume]')).to_be_visible()
        deny(a)
        pick(a,0,0)
        expect(a.locator('[data-exam-save-warning]')).to_be_visible()
        # 另一页也写满时，不能凭内存接管。
        deny(b)
        b.locator('[data-exam-action=resume]').click()
        expect(b.locator('[data-exam-choice="0"]').first).to_be_disabled()
        assert not b.evaluate('checkedAudio.some(a=>!a.paused)')
        b.evaluate('restore()')
        b.locator('[data-exam-action=resume]').click()
        b.wait_for_function('()=>checkedAudio.some(a=>a.muted&&!a.paused&&a.readyState>=2&&a.currentTime>0)')
        pick(b,0,2)
        expect(a.locator('[data-exam-choice="0"]').first).to_be_disabled()
        expect(a.locator('[data-exam-displaced]')).to_be_visible()
        a.locator('[data-exam-displaced] summary').click()
        expect(a.locator('[data-exam-displaced]')).to_contain_text('第 1 题 A')
        a.evaluate('restore()')
        a.evaluate("""()=>{const el=document.querySelector('[data-exam-choice="1"]');el.checked=true;el.dispatchEvent(new Event('change',{bubbles:true}))}""")
        pick(b,1,3)
        assert a.evaluate("JSON.parse(localStorage.getItem('tingye.exam.v1')).choices.slice(0,2)")==[2,3]
        assert not a.evaluate('checkedAudio.some(a=>!a.paused)')
        assert not errors,errors
        print('pass',width,'notes+takeover across 4 tabs+quota conflict')
    finally:
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for width in WIDTHS:run(browser,width)
        browser.close()
