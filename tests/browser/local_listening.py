"""本机真实浏览器的本地精听验收。静音 PCM 测试素材只在进程内产生，禁止公网、麦克风和模型请求。

python tests/browser/local_listening.py http://127.0.0.1:18839 <本机报告目录> [1366 390 320]
"""
import io,json,os,wave
from urllib.parse import unquote
from playwright.sync_api import sync_playwright,expect
from listening import BASE,OUT,WIDTHS,SETUP

def wav():
    stream=io.BytesIO()
    with wave.open(stream,'wb') as f:
        f.setnchannels(1);f.setsampwidth(2);f.setframerate(16000)
        f.writeframes(bytes(16000*2*7))
    return {'name':'campus-private748.wav','mimeType':'audio/wav','buffer':stream.getvalue()}

def sub(text,ext='srt'):
    return {'name':'campus-private748.'+ext,'mimeType':'text/plain','buffer':text.encode('utf-8')}

sample="""1
00:00:00,250 --> 00:00:01,500
<i>Welcome</i> to the library.
欢迎来到图书馆。

2
00:00:01,750 --> 00:00:02,950
Please bring your student card.
请带上学生证。

3
00:00:03,000 --> 00:00:05,000
We are open seven days a week.
我们每周开放七天。

4
00:00:05,000 --> 00:00:07,000
The reading room is on the second floor.
阅览室在二楼。"""

def check(browser,width):
    phone=width<600
    ctx=browser.new_context(viewport={'width':width,'height':{320:650,390:820}.get(width,850)},
        is_mobile=phone,has_touch=phone,reduced_motion='reduce',locale='zh-CN')
    ctx.add_init_script(SETUP)
    ctx.add_init_script("""const originalURL=URL.createObjectURL,originalRevoke=URL.revokeObjectURL;
      window.live=new Set(); window.created=0;
      URL.createObjectURL=file=>{let url=originalURL.call(URL,file);if(file instanceof File){live.add(url);created++}return url;};
      URL.revokeObjectURL=url=>{live.delete(url);originalRevoke.call(URL,url);};
      window.violations=[];
      document.addEventListener('securitypolicyviolation',ev=>violations.push(ev.violatedDirective));""")
    if width in [768,320]:ctx.add_init_script("localStorage.setItem('tingye.theme','dark');localStorage.setItem('tingye.look','warm')")
    if os.environ.get('LISTEN_AXE'):ctx.add_init_script(path=os.environ['LISTEN_AXE'])
    requests=[];errors=[]
    def gate(route):
        request=route.request
        requests.append((request.method,unquote(request.url)))
        if request.url.startswith((BASE+'/','blob:','data:')) and request.method in ('GET','HEAD') and '/api/explain' not in request.url:route.continue_()
        else:route.abort()
    ctx.route('**/*',gate)
    p=ctx.new_page();p.set_default_timeout(6500)
    p.on('pageerror',lambda error:errors.append(str(error)))
    report={'width':width}
    def loc(s):return p.locator(s).first
    def action(name):return '[data-ll="'+name+'"]'
    def hit(s):
        if phone:loc(s).tap()
        else:loc(s).click()
    def press(name):hit(action(name))
    def attach(key,file):loc('[data-pick='+key+']').set_input_files(file)
    def active(n):p.wait_for_function('n=>document.querySelector("[data-cue][aria-current]")?.dataset.cue===String(n)',arg=n)
    def time():return loc('audio[data-local-audio]').evaluate('e=>e.currentTime')
    def awaitPlay():p.wait_for_function('()=>{const m=document.querySelector("[data-local-audio]");return !m.paused&&m.muted&&!m.seeking}')
    def stopped():p.wait_for_function('()=>{const m=document.querySelector("[data-local-audio]");return m.paused&&!m.seeking}')
    def capture(name):
        p.wait_for_timeout(60)
        doc=p.evaluate('({horizontal:document.documentElement.scrollWidth-innerWidth,box:document.querySelector(".local-listening").getBoundingClientRect().width})')
        assert doc['horizontal']<=1,doc
        p.screenshot(path=OUT/f'local-{width}-{name}.png')
        if os.environ.get('LISTEN_AXE'):
            failures=p.evaluate("""async()=> (await axe.run(document.querySelector('.local-listening'),{
              runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa']}})).violations.map(v=>[v.id,v.nodes[0].target,v.nodes[0].failureSummary])""")
            report['axe_'+name]=failures
    try:
        p.goto(BASE+'/#bank')
        hit('[href="#local"]')
        expect(loc('.local-listening h1')).to_have_text('本地精听')
        expect(loc(action('open'))).to_be_disabled()
        capture('files')
        attach('audio',wav());attach('subtitle',sub('not a subtitle'))
        press('open')
        expect(loc('.ll-message')).to_contain_text('字幕')
        assert p.evaluate('live.size')==0
        attach('subtitle',sub(sample));press('open')
        expect(loc(action('play'))).to_be_visible()
        stopped()
        assert p.evaluate('mediaQA.plays===0&&live.size===1')
        expect(loc('.ll-reader')).to_contain_text('学生证')
        press('language');expect(loc('.ll-reader [lang=zh]')).not_to_be_visible()
        press('language');expect(loc('.ll-reader [lang=zh]')).to_be_visible()
        press('play');awaitPlay();active(0)
        press('play');stopped()
        capture('reading')
        loc('[data-rate]').select_option('1.5')
        assert loc('audio[data-local-audio]').evaluate('e=>e.playbackRate')==1.5
        loc('[data-mode]').select_option('once')
        hit('[data-cue="1"]');awaitPlay();active(1)
        stopped();assert abs(time()-2.95)<.04,time()
        loc('[data-mode]').select_option('repeat')
        press('play');awaitPlay()
        p.wait_for_timeout(935)
        assert 1.71<=time()<2.95,time()
        awaitPlay()
        press('words');stopped()
        hit('[data-term="student"]')
        expect(loc('#word-term')).to_have_value('student')
        assert not loc('#word-form [data-excerpt]').inner_text().strip()
        p.keyboard.press('Escape')
        press('write');stopped()
        expect(loc('.ll-reader')).not_to_be_visible()
        expect(loc('.ll-reference')).not_to_be_visible()
        expect(loc('[data-mode]')).to_have_value('once')
        loc('[data-write]').fill('Please bring your card.')
        loc('[data-write]').press('Control+Enter')
        expect(loc('.ll-result')).to_contain_text('漏写 student')
        expect(loc('.ll-reference')).to_contain_text('Please bring')
        capture('dictation')
        loc('[data-write]').fill('Please bring your student CARD!')
        expect(loc('.ll-reference')).not_to_be_visible()
        press('check');expect(loc('.ll-result')).to_contain_text('正确')
        press('next');awaitPlay()
        expect(loc('[data-write]')).to_have_value('')
        loc('[data-write]').fill('PrivateDraft748')
        press('prev')
        expect(loc('[data-write]')).to_have_value('Please bring your student CARD!')
        press('read')
        loc('[data-mode]').select_option('free')
        hit('[data-cue="0"]');awaitPlay()
        p.wait_for_function('()=>document.querySelector("[data-local-audio]").currentTime>1.51')
        active(1)
        p.evaluate("""()=>{document.body.setAttribute('data-study-open','');document.dispatchEvent(new Event('tingye-room-visibility'));document.body.removeAttribute('data-study-open')}""")
        stopped()
        press('reset');press('keep')
        assert p.evaluate('live.size')==1
        press('reset');press('discard')
        assert p.evaluate('live.size')==0
        assert not loc('.ll-reader').count()
        attach('audio',wav())
        attach('subtitle',sub('WEBVTT\n\n00:08.000 --> 00:10.000\nOut of range','vtt'))
        press('open');expect(loc('.ll-message')).to_contain_text('对齐')
        assert p.evaluate('live.size')==0
        attach('subtitle',sub('WEBVTT\n\nNOTE ignore\n\n00:00.000 --> 00:03.000\nNew material.\n\n00:03.000 --> 00:07.900\nEnd of the exercise.','vtt'))
        press('open');expect(loc('.ll-message')).to_contain_text('截短')
        expect(loc(action('language'))).not_to_be_visible()
        press('write');expect(loc('[data-write]')).to_have_value('')
        press('read')
        press('play');awaitPlay()
        press('back')
        expect(loc('.local-listening')).not_to_be_visible()
        assert p.evaluate('live.size')==0
        report['media']=p.evaluate('({plays:mediaQA.plays,microphone:mediaQA.microphone,created,remaining:live.size})')
        assert not report['media']['microphone']
        assert not p.evaluate("()=>/private748|PrivateDraft748|Welcome to the library|Please bring your student/.test(JSON.stringify([localStorage,sessionStorage]))")
        assert not [u for method,u in requests if method not in ('GET','HEAD') or '/api/explain' in u or
                    'private748' in u or 'PrivateDraft748' in u or 'Please bring your' in u]
        assert not errors and not p.evaluate('violations'),(errors,p.evaluate('violations'))
        print('OK',report)
        (OUT/f'local-{width}.json').write_text(json.dumps(report,indent=2),'utf8')
        assert not any(v for k,v in report.items() if k.startswith('axe_'))
    except BaseException:
        print(width,p.url,errors,loc('body').inner_text()[-400:])
        p.screenshot(path=OUT/f'local-{width}-error.png');raise
    finally:ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in WIDTHS:check(browser,width)
        finally:browser.close()
