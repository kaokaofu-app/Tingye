"""仅访问回环副本。保留浏览器的两个独立 HTTPS 来源、Cookie 属性、策略和共享导航。
先启动 tests/guest_preview.py 和 Next standalone，再给脚本主端口、研习室端口和输出目录。
"""
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect
import json,sys,os
from http.client import HTTPConnection

MAIN='https://listen.kaokaofu.top'
ROOM=os.environ.get('TINGYE_QA_STUDY_ORIGIN','https://study.kaokaofu.top')
if ROOM not in ('https://study.kaokaofu.top','https://notes-qa.kaokaofu.top'):
    raise ValueError('本地回环仅允许主研习室和独立笔记演习两种站点。')
DESK_PORT,ROOM_PORT=map(int,sys.argv[1:3])
OUT=Path(sys.argv[3]).resolve()
OUT.mkdir(exist_ok=True,parents=True)
WIDTHS=[int(v) for v in sys.argv[4:]] or [1366,390]
AXE=os.getenv('TINGYE_AXE_PATH')

# Playwright 的 route.fetch 会等待无限流结束。长连接检查真实响应头、首帧和版本后主动断开。
def first_event(route,port,path,headers,state):
    client=HTTPConnection("127.0.0.1",port,timeout=5)
    try:
        client.request("GET",path,headers={**headers,"accept-encoding":"identity"})
        response=client.getresponse()
        kind=response.getheader("Content-Type","")
        assert response.status==200 and kind.startswith("text/event-stream"),("SSE",response.status)
        data=None
        frame=bytearray()
        for _ in range(12):
            line=response.readline(262144)
            assert line, "SSE 未返回首帧"
            frame.extend(line)
            if line.startswith(b'data:'):
                data=json.loads(line[5:])
            if not line.strip():
                break
        assert isinstance(data,dict) and "revision" in data
        assert bytes(frame).endswith((b"\n\n",b"\r\n\r\n"))
        state['sse_frames']=state.get('sse_frames',0)+1
        return route.fulfill(status=response.status,content_type=kind,body=bytes(frame))
    finally:
        client.close()

def new(browser,width):
    state={'errors':[],'http':[],'api':{},'model':0,'fail':'','blocked':[],'redirects':[],'docs':[]}
    ctx=browser.new_context(viewport=dict(width=width,height=844),accept_downloads=True,service_workers='block',
        locale='zh-CN',is_mobile=width<=500,has_touch=width<=500,reduced_motion='reduce')
    ctx.add_init_script("""const original=HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play=function(){this.muted=true;return original.apply(this,arguments)};""")
    def request(route):
        r=route.request
        u=urlsplit(r.url)
        if r.url.startswith(('blob:','data:')):return route.continue_()
        if u.hostname not in ['listen.kaokaofu.top',urlsplit(ROOM).hostname]:
            state['blocked'].append(u.hostname)
            return route.abort()
        if u.path in ['/api/explain','/api/chat','/api/chat/stream','/api/tts','/api/whisper','/api/tutor'] and r.method=='POST':
            state['model']+=1
            return route.abort()
        port=DESK_PORT if u.hostname=='listen.kaokaofu.top' else ROOM_PORT
        try:
            if state['fail']==u.path and r.method=='POST':
                state['fail']=''
                return route.fulfill(status=503,content_type='application/json',body='{}')
            headers={k:v for k,v in r.all_headers().items() if k.lower() not in ('content-length','host','connection','accept-encoding')}
            headers['host']=u.hostname
            if u.path in ('/api/task-board/events','/api/calendar/stream') and r.method=='GET':
                return first_event(route,port,u.path+('?'+u.query if u.query else ''),headers,state)
            uri='http://127.0.0.1:'+str(port)+u.path+('?'+u.query if u.query else '')
            response=route.fetch(url=uri,headers=headers,max_redirects=0,timeout=16000)
            assert urlsplit(response.url).hostname=='127.0.0.1'
            if u.path=='/api/settings/ui' and response.status==200:
                state['language']=response.json().get('language')
            if r.is_navigation_request():state['docs'].append([u.path,response.status])
            if u.path.startswith('/api/'):
                state['api'][u.path]=response.status
            if response.status>=400:
                state['http'].append([r.method,u.path,response.status])
            if response.status in [301,302,303,307,308]:
                target=urlsplit(response.headers['location'])
                assert target.hostname in [None,'localhost','127.0.0.1',u.hostname],target.hostname
                # 与正式 TLS 入口一致。禁止跟随后端返回的外站跳转。
                location='https://'+u.hostname+target.path+('?'+target.query if target.query else '')
                assert r.method=='GET' and r.is_navigation_request(),u.path
                state['redirects'].append([u.path,target.path])
                # 让每次导航都重新经过回环路由，避免浏览器直接跟随 HTTP 3xx 的第二跳。
                return route.fulfill(status=200,content_type='text/html',body='<script>location.replace('+json.dumps(location).replace('<','\\u003c')+'+location.hash)</script>')
            route.fulfill(response=response)
        except Exception as exc:
            if 'closed' not in str(exc):
                state['errors'].append(u.path+':'+type(exc).__name__+' '+str(exc)[:95])
            try:route.abort()
            except Exception:pass
    ctx.route('**/*',request)
    ctx.route_web_socket('**/*',lambda ws:ws.close())
    def page():
        p=ctx.new_page()
        p.set_default_timeout(12000)
        p.on('pageerror',lambda e:state['errors'].append(str(e)[:115]))
        return p
    return ctx,page,state

def inspect(p,width,tag):
    # 先等待目标页面的真实控件，避免把旧页提示或跳转中的空白误判为已通过。
    for f in p.frames:
        if not f.url.startswith('about'):f.evaluate('() => document.fonts.ready.then(()=>true)')
    p.screenshot(path=OUT/(str(width)+'-'+tag+'.png'))
    for f in p.frames:
        if f.url.startswith('about'):continue
        sizes=f.evaluate('({width:innerWidth,sw:document.documentElement.scrollWidth})')
        assert sizes['sw']<=sizes['width']+1,(tag,sizes)
        if AXE and f.url.startswith(ROOM):
            if not f.evaluate('!!window.axe'):f.evaluate(Path(AXE).read_text('utf8'))
            issues=f.evaluate("""async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
                return r.violations.map(v=>[v.id,v.impact,v.nodes.length,v.nodes.slice(0,9).map(n=>[n.target.join(' '),n.failureSummary.slice(0,370)])])}""")
            (OUT/f'{width}-{tag}-axe.json').write_text(json.dumps(issues,ensure_ascii=False,indent=2),'utf8')
            print('axe',width,tag,[(i[0],i[2]) for i in issues])

def run(browser,width):
    ctx,make,state=new(browser,width)
    p=make()
    try:
        p.goto(MAIN+'/#studio', wait_until='domcontentloaded')
        p.locator('.q-prompt').wait_for(state='attached')
        if width<=760:p.locator('[data-act=jump-question]').click()
        question=p.locator('.q-prompt').inner_text()
        p.locator('[data-option]').first.click()
        p.locator('[data-act=submit]').click()
        if not p.locator('.study-room-review').is_visible():p.locator('#study-tools summary').click()
        p.locator('.study-room-review').click()
        child=p.frame_locator('#embedded-room iframe')
        child.locator('#ty-note').wait_for(timeout=35000)
        expect(child.locator('.ty-material')).to_contain_text(question)
        expect(child.locator('html')).to_have_attribute('data-shared-navigation','true')
        expect(child.locator('html')).to_have_attribute('lang','zh')
        expect(child.locator('[data-desktop-sidebar]')).not_to_be_visible()
        expect(child.locator('body')).not_to_contain_text('ModelGo')
        expect(p.locator('[data-room-help]')).to_have_text('讲解本题')
        inspect(p,width,'entry')
        child.get_by_role('button',name='同义替换').click()
        note='这一题的原文和选项表达的是同一件事。'
        child.locator('#ty-note').fill(note)
        child.locator('#ty-next').fill('先找动词，再核对主语。')
        with p.expect_download() as dl:
            child.get_by_role('button',name='下载文本').click()
        content=dl.value.path().read_text(encoding='utf-8-sig')
        assert all(v in content for v in (note,question,'同义替换'))
        inspect(p,width,'writing')
        state['fail']='/api/notebooks/actions/add-record'
        child.get_by_role('button',name='保存笔记').click()
        expect(child.locator('.ty-review [role=alert]')).to_contain_text('重试')
        child.get_by_role('button',name='重试保存').click()
        expect(child.locator('.ty-review [role=status]')).to_contain_text('已保存到')
        assert not state['blocked'],state['blocked']
        state['fail']=''
        p.locator('[data-room-help]').click()
        expect(p.locator('#embedded-room')).not_to_be_visible()
        expect(p.locator('dialog[open]')).to_contain_text('第 1 题')
        assert state['model']==0
        p.keyboard.press('Escape')
        if not p.locator('.study-room-review').is_visible():p.locator('#study-tools summary').click()
        p.locator('.study-room-review').click()
        expect(child.locator('#ty-note')).to_have_value(note,timeout=22000)
        child.get_by_role('button',name='保存笔记').click()
        expect(child.locator('.ty-review [role=status]')).to_contain_text('这条笔记已保存在')
        # 在同一台设备另一标签中打开工作区。退出失败必须保留界面，成功后两个窗口都不能再看见旧资料。
        other=make()
        other.goto(MAIN+'/?view=study-room',wait_until='domcontentloaded')
        second=other.frame_locator('#embedded-room iframe')
        expect(second.locator('#ty-note')).to_have_value('',timeout=20000)
        second.locator('#ty-note').fill('另一个窗口')
        child.get_by_role('button',name='我的笔记').click()
        book=child.locator('.ty-folder button').filter(has_text='真题复盘')
        expect(book).to_be_visible(timeout=20000)
        search=child.get_by_role('searchbox',name='搜索真题复盘')
        expect(search).to_be_visible(timeout=15000)
        expect(child.locator('.ty-rows li')).to_have_count(1)
        search.fill('不应该有这段话')
        expect(child.locator('.ty-rows li')).to_have_count(0)
        expect(child.get_by_role('button',name='导出 0 条')).to_be_disabled()
        child.get_by_role('button',name='清除筛选').click()
        search.fill('先找动词')
        expect(child.locator('.ty-rows li')).to_have_count(1)
        with p.expect_download() as batch:
            child.get_by_role('button',name='导出 1 条').click()
        batch_text=batch.value.path().read_text(encoding='utf-8-sig')
        assert note in batch_text and question in batch_text and '另一个窗口' not in batch_text
        child.get_by_role('button',name='清除筛选').click()
        inspect(p,width,'books')
        if width in (390,1366):
            # 从检索结果直接进原题，避免空白笔记页多走两层。
            child.locator('.ty-rows li button').first.click()
        else:
            book.click()
        row=child.locator('.dt-fav-record-title')
        expect(row).to_have_count(1,timeout=12000)
        if width not in (390,1366):row.first.click()
        expect(child.locator('body')).to_contain_text(note,timeout=15000)
        expect(child.locator('body')).to_contain_text(question)
        expect(child.locator('.ty-readback')).to_contain_text('先找动词，再核对主语。')
        expect(child.locator('.ty-answer-line')).to_have_count(4)
        with p.expect_download() as saved:
            child.get_by_role('button',name='下载这条笔记').click()
        assert saved.value.path().read_text(encoding='utf8')==dl.value.path().read_text(encoding='utf8')
        inspect(p,width,'note')
        tool=p.locator('[data-study-nav-slot] select').first
        if p.locator('#mobile-menu').is_visible():p.locator('#mobile-menu').click()
        tool=p.locator('[data-study-nav-slot] select:visible').first
        tool.select_option('/profile',force=True)
        leave=child.locator('[data-study-exit]')
        expect(leave).to_be_visible(timeout=15000)
        expect(child.locator('input[type=password]')).to_have_count(0)
        expect(child.locator('a[href="/session-handoff"]')).to_have_count(0)
        inspect(p,width,'profile')
        leave.click()
        for message in ('其他标签页也会退出','无法再访问','退出不会删除服务器上的笔记','本机的做题记录会保留'):
            expect(child.get_by_role('alertdialog')).to_contain_text(message)
        inspect(p,width,'confirm')
        child.get_by_role('button',name='取消',exact=True).click()
        leave.click()
        state['fail']='/api/auth/logout'
        child.get_by_role('button',name='确认退出').click()
        expect(child.get_by_role('alertdialog')).to_contain_text('重试退出')
        expect(second.locator('#ty-note')).to_have_value('另一个窗口')
        child.get_by_role('button',name='重试退出').click()
        expect(p.locator('#embedded-room iframe')).to_have_count(0)
        expect(other.locator('#embedded-room iframe')).to_have_count(0)
        expect(p.locator('.q-prompt')).to_have_text(question)
        assert state['model']==0 and not state['errors'] and not state['http'] and not state['blocked'],state
        print('pass',width,'model',state['model'],'http',state['http'][:12],'errors',state['errors'][:3])
    except Exception as exc:
        try:
            p.screenshot(path=OUT/f'{width}-fail.png',timeout=3400)
            print('frames',[(urlsplit(f.url).path,f.locator('body').inner_text(timeout=1400)[:110]) for f in p.frames])
        except Exception:pass
        print('http',state['http'][:20], 'api',list(state['api'].items())[-18:],'error',state['errors'][:6])
        print(str(exc)[:510])
        raise
    finally:
        (OUT/f'{width}-result.json').write_text(json.dumps(state,ensure_ascii=False,indent=2),encoding='utf-8')
        for tab in ctx.pages:
            try:tab.wait_for_load_state('networkidle',timeout=3800)
            except Exception:pass
        ctx.unroute_all(behavior='wait')
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=[
            '--mute-audio','--disable-background-networking','--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
        try:
            for width in WIDTHS:run(browser,width)
        finally:browser.close()
