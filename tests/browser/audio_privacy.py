"""静音验证三条入口共用设置、切卷与试听的边界。浏览器与每个播放器两层静音，不改系统音量。"""
from learning import BASE,OUT,WIDTHS,context,expect,sync_playwright,PAPER

def trace(page):
    # 在调用 play 前读取产品真正想用的值，然后再次强制播放器静音。
    page.evaluate("""()=>{
      const play=HTMLMediaElement.prototype.play;
      window.calls=[];window.samples=[];
      HTMLMediaElement.prototype.play=function(){
        calls.push({url:this.src,level:this.volume,muted:this.muted});samples.push(this);
        this.muted=true;
        return play.apply(this,arguments);
      };
    }""")

def slider(page,css,value):
    page.locator(css).evaluate("""(el,value)=>{el.value=String(value);el.dispatchEvent(new Event('input',{bubbles:true}))}""",value)

def shot(p,width,name):
    doc=p.evaluate("""()=>{const v=document.querySelector('[data-exam-volume]').getBoundingClientRect();
        return {r:v.right,l:v.left,w:innerWidth,s:document.documentElement.scrollWidth};}""")
    assert doc['w']>=doc['s']-1 and doc['l']>=0 and doc['r']<=doc['w']+1,doc
    p.screenshot(path=OUT/f'audio-{name}-{width}.png')

def run(browser,width):
    ctx,p=context(browser,width)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    def action(name):return p.locator(f'[data-exam-action="{name}"]').first
    def pick():
        p.goto(BASE+'/#exam')
        p.locator('[data-exam-pick]').select_option(PAPER+'-full')
        expect(action('preview')).to_be_visible()
    def stopped():
        p.wait_for_function('()=>samples.length && samples.every(a=>a.muted&&a.paused&&!a.hasAttribute("src"))')
        assert p.evaluate("localStorage.getItem('tingye.exam.v1')")==None
    try:
        pick()
        trace(p)
        assert not p.evaluate('calls.length')
        slider(p,'[data-exam-level]',26)
        shot(p,width,'before')
        action('preview').click()
        p.wait_for_function('()=>samples.some(a=>a.muted&&!a.paused&&a.currentTime>.03)')
        first=p.evaluate('calls.at(-1)')
        assert first['url'].endswith('#t=0,5') and abs(first['level']-.26)<.001 and not first['muted'],first
        assert p.evaluate("localStorage.getItem('tingye.exam.v1')")==None
        # 换套停止旧试音，下一次使用新卷首段，不写任何答题或考试时间。
        p.locator('[data-exam-pick]').select_option('cet6-2021-12-1-full')
        stopped()
        action('preview').click()
        p.wait_for_function('()=>samples.at(-1).muted&&samples.at(-1).currentTime>.04')
        assert p.evaluate("calls.at(-1).url!==calls[0].url")
        if width in (1366,390):
            stopped()
            expect(action('preview')).to_have_attribute('aria-pressed','false')
            action('preview').click()
            p.wait_for_function('()=>samples.at(-1).muted&&!samples.at(-1).paused')
        p.goto(BASE+'/#studio')
        p.locator('#playback-settings').wait_for(state='attached')
        stopped()
        slider(p,'#volume-level',0)
        assert p.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1')).prefs.volume")==0
        assert p.locator('#audio').evaluate("a=>a.muted&&a.volume===0")
        # 独立 React 整卷刚打开就必须静音，且不能为了看写作提前申请原声。
        b=ctx.new_page()
        b.on('pageerror',lambda e:errors.append(str(e)))
        b.set_default_timeout(10000)
        files=[]
        b.on('request',lambda r: files.append(r.url) if r.resource_type=='media' else None)
        b.goto(BASE+'/practice/index.html?paper='+PAPER)
        player=b.locator('audio[controls]').first
        player.wait_for(state='attached')
        b.wait_for_function('()=>document.querySelector("audio[controls]")?.muted')
        assert not files and player.get_attribute('preload')=='none',files
        pick()
        expect(action('preview')).to_be_disabled()
        # 仅在暂停状态模拟用户调音量。上一页已静音，即使本页变响也不能自动开声。
        slider(p,'[data-exam-level]',38)
        p.wait_for_function("()=>JSON.parse(localStorage.getItem('tingye.study.v1')).prefs.volume===.38")
        b.wait_for_timeout(250)
        assert player.evaluate('a=>a.paused&&a.muted')
        b.reload()
        b.wait_for_function('()=>document.querySelector("audio[controls]")?.volume===.38')
        assert player.evaluate('a=>a.paused&&!a.muted')
        player.evaluate('a=>{a.muted=true}')
        expect(action('preview')).to_be_disabled()
        shot(p,width,'silent')
        assert p.locator('[data-exam-volume]').get_attribute('data-muted')=='true'
        action('start').click()
        p.wait_for_function('()=>samples.at(-1)?.muted&&!samples.at(-1).paused&&samples.at(-1).currentTime>.09')
        assert p.evaluate("calls.at(-1).muted&&!calls.at(-1).url.includes('#t=')")
        expect(p.locator('[data-exam-phase=active]')).to_be_visible()
        assert p.locator('[data-exam-action=preview],input[type=range]:visible:not([data-exam-level])').count()==0
        shot(p,width,'active')
        assert not errors,errors
        print(width,'5s preview, real track changes, no timer, silent practice, cross-tab mute, exam OK',flush=True)
    except Exception:
        print(p.url,errors,p.evaluate("window.calls?.map(x=>[x.level,x.muted])"),flush=True)
        p.screenshot(path=OUT/f'failed-{width}.png')
        raise
    finally:ctx.close()

if __name__=='__main__':
    with sync_playwright() as runtime:
        browser=runtime.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in WIDTHS:run(browser,width)
        finally:browser.close()
