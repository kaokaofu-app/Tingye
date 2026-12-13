"""纯本地验证 AI 表单，拦截所有模型调用，断言表单、记忆、取消、失效与密钥隔离。"""
from learning import BASE,OUT,WIDTHS,context
from playwright.sync_api import sync_playwright,expect
import json

def exercise(browser,width):
    ctx,p=context(browser,width)
    calls=[]; errors=[]; hold=[]
    def isolate(route):
        data=route.request.post_data_json
        calls.append(data)
        if data.get("followup")=="STOP":
            hold.append(route)
            return
        if data.get("followup")=="ERROR":
            route.fulfill(status=429,json={'error':'本地限额测试'})
            return
        route.fulfill(json={'text':f"第 {len(calls)} 次本地验证\n\n**原文依据**\n\n- 听清动词\n- 留意地点\n\n<img alt='no'> 不渲染外部内容\n\n[链接](https://invalid.example/) ![内容](https://invalid.example/img)",'totalTokens':101})
    p.route("**/api/explain",isolate)
    p.on('pageerror',lambda e:errors.append(str(e)))
    def grab(name):
        p.wait_for_timeout(90)
        assert p.evaluate('document.documentElement.scrollWidth <= innerWidth+1')
        assert p.locator('#dialog').evaluate('d=>d.scrollWidth<=d.clientWidth+1')
        p.screenshot(path=OUT/f'coach-{width}-{name}.png')
    def send(question):
        p.locator('#followup').fill(question)
        p.locator('#send-ai').click()
    try:
        p.goto(BASE+'/#studio')
        expect(p.locator('.q-prompt')).to_be_attached()
        if width<=760:p.locator('[data-act=jump-question]').click()
        p.locator('[data-act=ask-ai]').click()
        expect(p.locator('#send-ai')).to_be_disabled()
        p.locator('#ask-form [data-suggestion]').first.click()
        suggestion=p.locator('#followup').input_value()
        p.locator('[data-act=ai-settings]').click()
        grab('settings')
        p.locator('#ai-key').fill('coach-local-placeholder')
        p.locator('#settings-form button[type=submit]').click()
        assert p.locator('#followup').input_value()==suggestion
        assert not calls
        expect(p.locator('#send-ai')).to_be_enabled()
        p.locator('#send-ai').click()
        expect(p.locator('#ai-response')).to_contain_text('第 1 次')
        expect(p.locator('#ai-response strong')).to_have_text('原文依据')
        expect(p.locator('#ai-response li')).to_have_count(2)
        expect(p.locator('#ai-response img,#ai-response a')).to_have_count(0)
        p.locator('#coach-evidence summary').click()
        p.locator('#coach-evidence [data-clip]').first.click()
        expect(p.locator('#coach-evidence [data-clip]').first).to_have_attribute('aria-pressed','true')
        p.locator('#coach-evidence summary').click()
        expect(p.locator('#coach-evidence [data-clip]').first).to_have_attribute('aria-pressed','false')
        expect(p.locator('#ai-usage')).to_contain_text('101 tokens')
        assert len(calls)==1 and 'previous' not in calls[0] and 'draft' not in calls[0]
        send(suggestion)
        expect(p.locator('#ai-usage')).to_contain_text('无新增调用')
        assert len(calls)==1
        p.locator('#followup').fill('附上一轮')
        p.locator('#ai-previous').check()
        grab('continue')
        p.locator('#send-ai').click()
        expect(p.locator('#ai-response')).to_contain_text('第 2 次')
        assert calls[1]['previous']['question']==suggestion
        send('新问题')
        expect(p.locator('#ai-response')).to_contain_text('第 3 次')
        assert 'previous' not in calls[2]
        send('ERROR')
        expect(p.locator('#ai-response')).to_contain_text('本地限额测试')
        send('STOP')
        expect(p.locator('#ai-stop')).to_be_visible()
        p.locator('#ai-stop').click()
        expect(p.locator('#ai-response')).to_contain_text('已停止等待')
        for pending in hold:
            pending.abort("aborted")
        assert len(calls)==5
        p.locator('[data-act=ai-settings]').click()
        p.locator('#ai-key').fill('coach-second-placeholder')
        p.locator('#settings-form button[type=submit]').click()
        expect(p.locator('#ai-answer')).not_to_be_visible()
        send(suggestion)
        expect(p.locator('#ai-response')).to_contain_text('第 6 次')
        assert calls[-1]['key']=='coach-second-placeholder'
        assert not p.evaluate("()=>[localStorage,sessionStorage].some(storage=>JSON.stringify(storage).includes('placeholder'))")
        p.locator('[data-act=ai-settings]').click()
        p.locator('[data-act=forget-key]').click()
        expect(p.locator('#ai-key')).to_have_value('')
        p.keyboard.press('Escape')
        p.locator('[data-act=ask-ai]').click()
        expect(p.locator('#send-ai')).to_be_disabled()
        expect(p.locator('#ai-answer')).not_to_be_visible()
        assert not errors,errors
        print(width,'coach, opt-in, re-use, cancel, 429, credentials OK')
    except Exception:
        print(width,'calls',len(calls),'errors',errors)
        p.screenshot(path=OUT/f'failed-{width}.png')
        raise
    finally:
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        b=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for w in WIDTHS:exercise(b,w)
        finally:b.close()
