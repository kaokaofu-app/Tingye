"""从共享侧栏逐页进入研习室，读回实际内容、滚动范围与可访问性，不代替用户调用 AI。"""
import json
from urllib.parse import urlsplit
from room import MAIN,ROOM,OUT,WIDTHS,inspect,new,expect,sync_playwright

def check(browser,width):
    ctx,make,state=new(browser,width)
    warm=width in [390,1280]
    dark=width in [390,820]
    ctx.add_init_script("""if(self===top){localStorage.setItem('tingye.look','%s');localStorage.setItem('tingye.theme','%s')}"""%
                        ('warm' if warm else 'workspace','dark' if dark else 'light'))
    p=make()
    views=[]
    try:
        p.goto(MAIN+'/?view=study-room',wait_until='domcontentloaded')
        embedded=p.frame_locator('#embedded-room iframe')
        embedded.locator('#ty-note').wait_for(timeout=35000)
        tool=p.locator('[data-study-nav-slot] select').first
        expect(tool).to_have_value('/chat')
        routes=tool.locator('option').evaluate_all('rows=>rows.map(r=>[r.value,r.label]).filter(r=>r[0])')
        assert len(routes)==len(set(a for a,b in routes))
        assert {v[0] for v in routes}=={'/chat','/calendar','/kanban','/notebooks','/profile'},routes
        print(width,'entries',routes,flush=True)
        for href,label in routes:
            if href!='/chat':
                if p.locator('#mobile-menu').is_visible():p.locator('#mobile-menu').click()
                visible=p.locator('[data-study-nav-slot] select:visible').first
                visible.select_option(href,force=True)
            expect(tool).to_have_value(href,timeout=16000)
            frame=next(frame for frame in p.frames if frame.url.startswith(ROOM))
            frame.wait_for_function("""()=>document.documentElement.dataset.sharedNavigation==='true' &&
              document.body.innerText.trim().length>12 && !document.querySelector('main[aria-busy=true]')""",timeout=15000)
            controls={'/chat':'#ty-note','/calendar':'.dt-cal-new','/kanban':'input[placeholder*="任务"]',
                '/profile':'[data-study-exit]','/notebooks':'.ty-shelf-empty'}
            frame.locator(controls[href]+':visible').first.wait_for(timeout=20000)
            p.wait_for_timeout(250)
            assert urlsplit(frame.url).path==href,(label,frame.url)
            if href=='/notebooks':
                expect(frame.locator('.ty-shelf-empty')).to_contain_text('交卷后')
                expect(frame.get_by_role('button',name='写第一条复盘')).to_be_visible()
                expect(frame.get_by_role('button',name='新建笔记本')).to_have_count(1)
                expect(frame.locator('body')).not_to_contain_text('研究报告')
            meta=frame.evaluate("""()=>({
               sample:(document.querySelector('[data-desktop-main]')||document.body).innerText.slice(0,280), height:innerHeight,
               pages:[...document.querySelectorAll('h1,h2,h3')].map(x=>x.innerText.trim()).filter(Boolean).slice(0,8),
               theme:document.documentElement.className, dimensions:[innerWidth,document.documentElement.scrollWidth]})""")
            print(width,href,repr(meta['sample'][:58]),meta['dimensions'],flush=True)
            assert all(s not in meta['sample'] for s in ['Application error','This page could not','Unexpected error','Internal Server Error','Not authorized']),meta
            views.append({**meta,'label':label,'path':href})
            inspect(p,width,'tool'+href.replace('/','-'))
        assert not state['blocked'] and not state['errors'] and not state['http'] and not state['model'],state
    except Exception:
        p.screenshot(path=OUT/(str(width)+'-tools-error.png'))
        print(width,'http',state['http'][:15],'errors',state['errors'][:6],flush=True)
        raise
    finally:
        (OUT/f'{width}-views.json').write_text(json.dumps({'states':views,'transport':state},ensure_ascii=False,indent=2),encoding='utf8')
        for other in ctx.pages:
            if not other.is_closed():other.close()
        ctx.unroute_all(behavior='wait')
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio','--disable-background-networking',
            '--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
        try:
            for width in WIDTHS:check(browser,width)
        finally:browser.close()
