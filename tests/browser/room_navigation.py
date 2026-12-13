"""在两个回环服务上验收快速换页、同页连点、键盘焦点、滚动和独立入口。"""
from room import MAIN, ROOM, new, expect, sync_playwright

with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio','--disable-background-networking',
        '--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
    ctx,make,state=new(browser,1366)
    try:
        page=make()
        page.goto(MAIN+'/?view=study-room#papers',wait_until='domcontentloaded')
        room=page.frame_locator('#embedded-room iframe')
        room.locator('#ty-note').wait_for(timeout=28000)
        menu=page.locator('#nav [data-study-nav-slot]')
        note=menu.locator('[data-room-path="/notebooks"]')
        note.wait_for()
        note.evaluate('el=>window.savedAction=el')
        for delay in (0,14,55,110):
            # 最后一次选择必须生效，既不能退回过期页面，也不能额外打开标签页。
            page.evaluate("""async delay=>{
              for(const target of ['/notebooks','/calendar','/chat','/notebooks']){
                document.querySelector('#nav [data-room-path="'+target+'"]').click()
                await new Promise(done=>setTimeout(done,delay))
              }
            }""",delay)
            expect(note).to_have_attribute('aria-current','page',timeout=8000)
            room.locator('.ty-shelf-empty').first.wait_for(timeout=8000)
            page.wait_for_timeout(250)
            assert note.evaluate("el=>el===window.savedAction&&!el.hasAttribute('data-pending')")
            assert len(ctx.pages)==1
            menu.locator('[data-room-path="/chat"]').click()
            room.locator('#ty-note').wait_for()
        calls=[]
        page.on('request',lambda req:calls.append(req.resource_type))
        menu.locator('[data-room-path="/chat"]').evaluate('b=>{for(let i=0;i<10;i++)b.click()}')
        page.wait_for_timeout(300)
        assert not menu.locator('[data-pending]').count()
        assert 'document' not in calls
        note.focus()
        note.press('Enter')
        room.locator('.ty-shelf-empty').first.wait_for()
        page.locator('[data-room-back]').click()
        expect(page.locator('#embedded-room')).to_be_hidden()
        assert not state['errors'] and not state['model'] and not state['http'],state
        page.goto(ROOM+'/chat',wait_until='domcontentloaded')
        page.locator('#ty-note').wait_for()
        expect(page.locator('[data-desktop-sidebar]')).to_be_visible()
        assert page.locator('[data-desktop-sidebar] button').count()>0
        print('PASS: burst switches, same-page repeats, keyboard, return, standalone')
    finally:
        ctx.close()
        browser.close()

