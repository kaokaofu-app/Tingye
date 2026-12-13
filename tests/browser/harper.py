"""真题交卷后的本机校对。仅回环地址、静音 Edge、隔离的临时档案。

python tests/browser/harper.py http://127.0.0.1:18838 <本地报告目录> [1366 390 320]
"""
import json,os,time
from urllib.parse import urlsplit
from learning import WIDTHS, OUT, BASE, PAPER, KEY, context, sync_playwright, expect

def run(browser,width):
    ctx,p=context(browser,width)
    errors=[];requests=[];headers={};report={'width':width}
    p.on('pageerror',lambda e:errors.append(str(e)))
    ctx.on('request',lambda r:requests.append((r.method,r.url)))
    def response(r):
        path=urlsplit(r.url).path
        if path.startswith('/vendor/harper'):headers[path]=r.headers
    ctx.on('response',response)
    ctx.add_init_script("""window.violations=[];
      document.addEventListener('securitypolicyviolation',e=>violations.push([e.violatedDirective,e.blockedURI]));
      if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{throw Error('拒绝麦克风')};
      """)
    if os.environ.get('LISTEN_AXE'):ctx.add_init_script(path=os.environ['LISTEN_AXE'])
    if width<=390:ctx.add_init_script("localStorage.setItem('tingye.theme','dark');localStorage.setItem('tingye.look','warm')")
    def el(s):return p.locator(s).first
    def hit(s):
        if width<=390:el(s).tap()
        else:el(s).click()
    def btn(name):return '[data-wc="'+name+'"]'
    def raw():return p.evaluate('k=>localStorage.getItem(k)',KEY)
    def resources():return [(m,u) for m,u in requests if '/vendor/harper' in u]
    def screen(name):
        p.wait_for_timeout(80)
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
        assert el('.wc-box').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
        p.screenshot(path=OUT/f'harper-{width}-{name}.png')
    try:
        original='😃 练习。 This is teh best way to lern English.'
        translation='She go to school every day.'
        p.goto(BASE+'/practice/index.html?paper='+PAPER)
        el('#draft-writing').fill(original)
        el('#draft-translation').fill(translation)
        assert not el('[data-check-host]').count() and not resources()
        p.get_by_role('button',name='交卷并查看结果',exact=True).click()
        p.get_by_role('button',name='确认交卷',exact=True).click()
        el('#report').wait_for()
        before=raw()
        ref=el('#part-writing a[href*="paperAction=revise"]')
        href=ref.get_attribute('href')
        ref.click()
        edit=el('[data-revision]')
        expect(edit).to_have_value(original)
        expect(el(btn('run'))).to_be_visible()
        assert not resources(),resources()
        edit.fill('这是一段中文')
        hit(btn('run'))
        expect(el('.wc-status')).to_contain_text('英文')
        assert not resources()
        edit.fill(original)
        start=time.monotonic()
        el(btn('run')).press('Enter')
        expect(el('.wc-line mark')).to_have_text('teh',timeout=22000)
        report['coldMs']=round((time.monotonic()-start)*1000)
        assert len(resources())==2,resources()
        assert all(m=='GET' and u.startswith(BASE+'/vendor/harper') for m,u in resources())
        wasm=headers['/vendor/harper.wasm']
        assert wasm['content-type'].startswith('application/wasm') and wasm['content-encoding']=='gzip',wasm
        assert 'wasm-unsafe-eval' in headers['/vendor/harper-worker.mjs']['content-security-policy']
        expect(el(btn('apply'))).to_be_in_viewport(ratio=0.95)
        screen('issue')
        if os.environ.get('LISTEN_AXE'):
            problems=p.evaluate("""async()=> (await axe.run(document.querySelector('.wc-box'),{runOnly:{
              type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations
              .map(v=>[v.id,v.nodes.map(n=>n.failureSummary)])""")
            report['axe']=problems
            assert not problems,problems
        hit(btn('select'))
        expect(edit).to_be_focused()
        assert edit.evaluate('e=>e.value.slice(e.selectionStart,e.selectionEnd)')=='teh'
        hit(btn('next'))
        expect(el('.wc-line mark')).to_have_text('lern')
        hit(btn('ignore'))
        expect(el('.wc-line mark')).to_have_text('teh')
        expect(edit).to_have_value(original)
        p.evaluate("""()=>{window.applied=0;document.querySelector('[data-revision]').addEventListener('input',()=>applied++)}""")
        hit(btn('apply'))
        expect(edit).to_have_value(original.replace('teh','the'))
        assert p.evaluate('applied')==1
        expect(el('[data-save-revision]')).to_be_enabled()
        expect(el('.wc-detail')).not_to_be_visible()
        edit.press('Control+z')
        expect(edit).to_have_value(original)
        expect(el(btn('undo'))).not_to_be_visible()
        begin=time.monotonic();hit(btn('run'))
        expect(el('.wc-line mark')).to_have_text('teh')
        report['warmMs']=round((time.monotonic()-begin)*1000)
        hit(btn('apply'));hit(btn('undo'))
        expect(edit).to_have_value(original)
        edit.fill('I have a apple.')
        hit(btn('run'));expect(el('.wc-status')).to_contain_text('冠词')
        hit(btn('apply'));expect(edit).to_have_value('I have an apple.')
        hit(btn('run'));expect(el('.wc-status')).to_contain_text('未发现')
        hit('[data-save-revision]');expect(el('[data-save-revision]')).to_be_disabled()
        assert raw()==before
        # 超长修订稿的头尾错误都要滚进输入框。回退浏览器无原生编辑命令时仍可撤销。
        lengthy="I enjoy reading at the library.\n"*25+'This is teh book.'
        edit.fill(lengthy)
        edit.evaluate('e=>e.scrollTop=0')
        hit(btn('run'));expect(el('.wc-line mark')).to_have_text('teh')
        hit(btn('select'))
        assert edit.evaluate('e=>e.value.slice(e.selectionStart,e.selectionEnd)')=='teh'
        p.wait_for_timeout(180)
        assert edit.evaluate('e=>e.scrollTop+e.clientHeight>=e.scrollHeight-50'),edit.evaluate('e=>[e.scrollTop,e.clientHeight,e.scrollHeight]')
        p.evaluate('document.execCommand=undefined')
        hit(btn('apply'))
        expect(edit).to_have_value(lengthy.replace('teh','the'))
        hit(btn('undo'));expect(edit).to_have_value(lengthy)
        p.evaluate('delete document.execCommand')
        edit.fill('They have teh <img src="invalid"> book.')
        hit(btn('run'));expect(el('.wc-line mark')).to_have_text('teh')
        assert not el('.wc-box img').count()
        edit.fill('I have revised this.')
        expect(el('.wc-detail')).not_to_be_visible()
        hit(btn('run'));expect(el('.wc-status')).to_contain_text('未发现')
        hit('[data-reset-revision]');hit('[data-reset-revision]')
        expect(edit).to_have_value('I have an apple.')
        expect(el('.wc-status')).to_contain_text('变化')
        assert raw()==before
        p.goto(BASE+href.replace('writing','translation'))
        expect(edit).to_have_value(translation)
        # 拒绝首次请求、在启动时取消，并在同页重试。保留交卷答案，绝不回退到外部检查服务。
        refused='**/vendor/harper.wasm*'
        ctx.route(refused,lambda r:r.abort())
        hit(btn('run'));expect(el('.wc-status')).to_contain_text('不可用')
        expect(edit).to_have_value(translation)
        ctx.unroute(refused)
        el(btn('run')).evaluate('b=>{b.click();b.click()}')
        expect(el('.wc-status')).to_contain_text('取消')
        el(btn('run')).evaluate("""b=>{b.click();const e=document.querySelector('[data-revision]');
            e.value='Different sentence.';e.dispatchEvent(new Event('input',{bubbles:true}))}""")
        expect(el('.wc-status')).to_contain_text('变化')
        edit.fill(translation)
        hit(btn('run'));expect(el('.wc-line mark')).to_have_text('go',timeout=22000)
        screen('translation')
        hit(btn('apply'));expect(edit).to_have_value('She goes to school every day.')
        hit('[data-save-revision]');expect(el('[data-save-revision]')).to_be_disabled()
        assert raw()==before
        assert not errors and not p.evaluate('violations'),(errors,p.evaluate('violations'))
        assert not [(m,u) for m,u in requests if '/api/explain' in u or m not in ('GET','HEAD') or
          not u.startswith((BASE+'/', 'blob:', 'data:'))],requests[-8:]
        report['originalPreserved']=True
        (OUT/f'harper-{width}.json').write_text(json.dumps(report,indent=2),'utf-8')
        print(width,'OK',report)
    except BaseException:
        print(width,errors,p.url,resources(),p.evaluate('window.violations'),el('[data-check-host]').inner_text() if el('[data-check-host]').count() else '')
        p.screenshot(path=OUT/f'harper-{width}-error.png')
        raise
    finally:ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in WIDTHS:run(browser,width)
        finally:browser.close()
