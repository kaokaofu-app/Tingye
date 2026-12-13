"""在隔离的静音浏览器里真实交卷、订正、复习与迁移。禁止用此脚本对公网发起写入。"""
import json,sys
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect

BASE=sys.argv[1].rstrip('/')
assert urlsplit(BASE).hostname in ('127.0.0.1','localhost','::1')
OUT=Path(sys.argv[2]);OUT.mkdir(exist_ok=True,parents=True)
WIDTHS=[int(w) for w in sys.argv[3:]] or [1366,390]
PAPER='cet4-2021-12-1'
KEY='tingye.paper.'+PAPER+'.attempt'
def context(browser,width):
    ctx=browser.new_context(viewport={'width':width,'height':840},accept_downloads=True,
          is_mobile=width<600,has_touch=width<600,reduced_motion='reduce',locale='zh-CN')
    ctx.add_init_script("""const play=HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play=function(){this.muted=true;return play.apply(this,arguments)};""")
    # 测试不访问研习室或模型，也不会发送任何用户凭据。
    ctx.route('**/*',lambda route: route.continue_() if route.request.url.startswith((BASE+'/', 'blob:', 'data:')) and not '/api/explain' in route.request.url else route.abort())
    page=ctx.new_page()
    page.set_default_timeout(8500)
    return ctx,page

def check(browser,width):
    ctx,p=context(browser,width)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    def url(view):p.goto(BASE+'/#'+view,wait_until='domcontentloaded')
    def grab(name):
        p.wait_for_timeout(80)
        doc=p.evaluate('({w:innerWidth,s:document.documentElement.scrollWidth})')
        assert doc['s']<=doc['w']+1,(doc,name)
        p.screenshot(path=OUT/f'flow-{width}-{name}.png')
    def read(k):return p.evaluate("k=>JSON.parse(localStorage.getItem(k))",k)
    def drill(select):
        p.locator('#listen-mode').select_option(select)
    def word(form,term,meaning):
        p.locator(form+' [name=term]').fill(term)
        p.locator(form+' [name=definition]').fill(meaning)
        p.locator(form+' [type=submit]').click()
        expect(p.locator('#dialog')).not_to_be_visible()
    try:
        url('papers')
        expect(p.locator('.volume-link')).to_have_count(72)
        p.select_option('select[data-filter=state]','audio')
        expect(p.locator('.volume-link')).to_have_count(58)
        p.select_option('select[data-filter=state]','silent')
        expect(p.locator('.volume-link')).to_have_count(14)
        p.locator('[data-reset]').click()
        p.locator('.archive-search input').fill('2021年12月 CET-4 第一套')
        expect(p.locator('.volume-link')).to_have_count(1)
        assert PAPER in p.locator('.volume-link').get_attribute('href')
        assert PAPER in p.locator('.resume-paper').get_attribute('href')
        p.locator('.volume-link').click()
        p.locator('#part-writing textarea').fill('Better listening grows out of patient practice.')
        assert not p.locator('[data-act=ask-ai]:visible').count()
        data=ctx.request.get(BASE+'/api/papers/'+PAPER).json()
        wrong=(ord(data['listening']['keys']['1'])-65+1)%4
        p.locator('#q1 button[aria-pressed]').nth(wrong).click()
        p.locator('#q36 select').select_option('A')
        url('papers')
        p.select_option('select[data-filter=state]','active')
        expect(p.locator('.volume-link')).to_have_count(1)
        grab('continue')
        p.locator('.resume-paper').click()
        expect(p.locator('#q36 select')).to_have_value('A')
        expect(p.locator('#part-writing textarea')).to_have_value('Better listening grows out of patient practice.')
        p.get_by_role('button',name='交卷并查看结果',exact=True).click()
        p.get_by_role('button',name='确认交卷',exact=True).click()
        p.locator('#report').wait_for()
        snapshot=read(KEY)['result']
        assert snapshot['blank']==53 and snapshot['right']+snapshot['wrong']==2,snapshot
        print(width,'real submission + resume OK',flush=True)
        url('mistakes')
        p.locator('.book-list').wait_for()
        grab('wrong-list')
        p.select_option('[data-subject]','选词填空')
        expect(p.locator('.book-row')).to_have_count(10)
        p.locator('[data-first]').click()
        p.locator('#reading-retry .rr-question').wait_for()
        assert not p.locator('[data-rr-ask]').count()
        correct=data['reading']['keys']['26']
        p.locator('#reading-retry input[value="'+correct+'"]').check(force=True)
        p.locator('.rr-primary[type=submit]').click()
        p.locator('.rr-result').wait_for()
        grab('reading-grade')
        assert read('tingye.correction.'+PAPER+'.reading.26')['done']
        p.keyboard.press('Escape')
        p.locator('#reading-retry').wait_for(state='detached')
        p.select_option('[data-subject]','听力')
        p.locator('[data-first]').click()
        p.locator('#studio:not([hidden]) .q-prompt').wait_for()
        if width<=760:p.locator('[data-act=jump-question]').click()
        assert not p.locator('.answer-review').count()
        p.locator('[data-option]').nth((wrong+3)%4).click()
        p.locator('[data-act=submit]').click()
        p.locator('.answer-review').wait_for()
        assert read('tingye.correction.'+PAPER+'.listening.1')['done']
        assert read(KEY)['result']==snapshot
        assert p.locator('#sentences .evidence').count()>0
        grab('listening-grade')
        p.locator('[data-act=back-mistakes]').click()
        p.locator('[data-state=done]').click()
        p.select_option('[data-subject]','')
        expect(p.locator('.book-row')).to_have_count(2)
        print(width,'independent reading and listening redo preserve grade',flush=True)
        url('vocab')
        p.locator('[data-wb=new]').first.click()
        word('#edit-vocab','commuter','通勤者')
        p.locator('[data-wb=new]').first.click()
        word('#edit-vocab','determination','决心')
        p.locator('[data-word-search]').fill('决心')
        expect(p.locator('.vocab-row')).to_have_count(1)
        p.locator('[data-wb=edit]').first.click()
        word('#edit-vocab','determination','坚定的决心')
        p.locator('[data-wb=review]').click()
        p.locator('[data-turn]').click()
        p.locator('[data-rating="3"]').wait_for()
        grab('flashcard')
        p.locator('[data-rating="3"]').click()
        p.locator('[data-turn]').click()
        p.keyboard.press('4') if p.locator('[data-rating="4"]').is_visible() else p.locator('[data-rating="4"]').click()
        p.locator('.wb-done').wait_for()
        p.keyboard.press('Escape')
        p.reload(wait_until='networkidle')
        study=read('tingye.study.v1')
        assert study['words']['commuter']['review']['reps']==1
        assert study['words']['determination']['meaning']=='坚定的决心'
        expect(p.locator('.learn-callout h2')).to_have_text('本轮已完成')
        grab('wordbook')
        print(width,'FSRS persisted',flush=True)
        url('progress')
        p.locator('[data-backup=save]').wait_for()
        grab('progress')
        with p.expect_download() as saved:
            p.locator('[data-backup=save]').click()
        backup=saved.value.path().read_bytes()
        payload=json.loads(backup)
        assert 'commuter' in payload['data']['words'] and PAPER in payload['data']['papers']
        assert 'apiKey' not in str(payload) and 'tingye.exam.v1' not in str(payload)
        ctx2,p2=context(browser,width)
        p2.on('pageerror',lambda e:errors.append(str(e)))
        p2.goto(BASE+'/#progress',wait_until='domcontentloaded')
        file={'name':'lesson-backup.json','mimeType':'application/json','buffer':backup}
        p2.locator('[data-file]').set_input_files(file)
        p2.locator('[data-apply-study]').wait_for()
        p2.screenshot(path=OUT/f'flow-{width}-preview.png')
        assert p2.evaluate("k=>localStorage.getItem(k)",KEY) is None
        p2.locator('[data-apply-study]').click()
        expect(p2.locator('#dialog')).not_to_be_visible()
        p2.wait_for_function("k=>!!localStorage.getItem(k)",arg=KEY)
        assert p2.evaluate("k=>JSON.parse(localStorage.getItem(k)).result",KEY)==snapshot
        p2.goto(BASE+'/#vocab')
        expect(p2.locator('.vocab-row')).to_have_count(2)
        ctx2.close()
        print(width,'backup preview and clean-profile restore OK',flush=True)
        url('bank')
        p.locator('[data-topic="讲座"]').click()
        expect(p.locator('.lesson-card').first).to_contain_text('讲座')
        p.locator('#library-search').fill('Bostonians')
        p.locator('[data-index="22"]').first.click()
        expect(p.locator('#question-body .q-prompt')).to_contain_text('Bostonians')
        if width<=760:p.locator('[data-act=jump-question]').click()
        p.locator('[data-act=hear-prompt]').click()
        p.wait_for_function("()=>{const a=document.querySelector('#audio');return a.muted&&a.currentTime>=1511&&a.currentTime<1517.5&&!a.paused}")
        p.wait_for_function("()=>!!document.querySelector('.word-now')")
        grab('cue')
        p.wait_for_function("()=>{const a=document.querySelector('#audio');return a.paused&&a.currentTime>=1516.8&&a.currentTime<1517.5}",timeout=11000)
        assert not errors,errors
        print(width,'actual muted audio + exact cue + word timing OK',flush=True)
    except Exception:
        print('at',p.url,'errors',errors,'body',p.locator('body').inner_text()[:410],flush=True)
        p.screenshot(path=OUT/f'failed-{width}.png')
        raise
    finally:
        ctx.close()
if __name__=='__main__':
    with sync_playwright() as runtime:
        browser=runtime.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for w in WIDTHS:check(browser,w)
        finally:browser.close()
