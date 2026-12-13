"""两个普通整卷及精听互斥，覆盖 BroadcastChannel 和无广播的浏览器。系统与播放器均不外放。"""
from learning import BASE,OUT,WIDTHS,context,expect,sync_playwright,PAPER

def check(browser,width,broadcast):
    ctx,first=context(browser,width)
    if not broadcast:ctx.add_init_script("delete window.BroadcastChannel")
    second=ctx.new_page()
    second.set_default_timeout(10000)
    failures=[]
    for p in [first,second]:
        p.on('pageerror',lambda e:failures.append(str(e)))
    def start(page):
        page.bring_to_front()
        a=page.locator('audio[controls]').first
        a.evaluate('a=>{a.muted=true;a.defaultMuted=true;return a.play()}')
        page.wait_for_function("()=>{const a=document.querySelector('audio[controls]');return a.muted&&!a.paused&&a.currentTime>.1}")
    def stopped(p):p.wait_for_function("()=>document.querySelector('audio').paused")
    try:
        for p in [first,second]:
            p.goto(BASE+'/practice/index.html?paper='+PAPER)
            p.locator('audio[controls]').first.wait_for(state='attached')
        start(first)
        start(second)
        stopped(first)
        start(first)
        stopped(second)
        second.goto(BASE+'/#studio')
        second.bring_to_front()
        second.locator('#play').click()
        second.wait_for_function("()=>{const a=document.querySelector('#audio'); return a.muted&&!a.paused&&a.currentTime>.1}")
        stopped(first)
        start(first)
        stopped(second)
        assert first.evaluate("localStorage.getItem('tingye.audio.focus.v1')===null")
        assert not failures,failures
        print(width,'broadcast' if broadcast else 'storage','paper ◀▶ paper ◀▶ studio OK',flush=True)
    finally:ctx.close()

if __name__=='__main__':
    with sync_playwright() as runtime:
        browser=runtime.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in WIDTHS:
                for broadcast in [True,False]:check(browser,width,broadcast)
        finally:browser.close()
