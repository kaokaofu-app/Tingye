"""本机两份独立 Edge 档案，验证恢复旧版听写、笔记、模考和生词，禁止外网及麦克风。"""
import json
from playwright.sync_api import expect, sync_playwright
from learning import BASE, OUT, WIDTHS, context
from listening import ID, SETUP

STUDY='tingye.study.v1'
EXAM='tingye.exam.v1'
def profile(browser,width,errors):
    ctx,p=context(browser,width)
    p.add_init_script(SETUP)
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.goto(BASE+'/#progress',wait_until='domcontentloaded')
    p.locator('[data-backup=save]').wait_for()
    return ctx,p

def write(p,key,value):
    p.evaluate('([k,v])=>localStorage.setItem(k,JSON.stringify(v))',[key,value])

def read(p,key):
    return p.evaluate('k=>JSON.parse(localStorage.getItem(k))',key)

def export_from(p):
    with p.expect_download() as download:
        p.locator('[data-backup=save]').click()
    return dict(name='study.json',mimeType='application/json',buffer=download.value.path().read_bytes())

def saved_device(browser,width,errors):
    ctx,p=profile(browser,width,errors)
    try:
        line,exam=p.evaluate("""async id=>{
            const lesson=await(await fetch('/api/library/'+id)).json();
            const library=await(await fetch('/api/library?view=study')).json();
            return [lesson.sentences[0].id,library.find(l=>l.exam).id];
        }""",ID)
        # 旧版听写只在 tingye.dictation 存档，不要求用户先打开每一句完成迁移。
        write(p,STUDY,dict(lastLesson=ID,lessons={ID:dict(notes={line:'recorded note'})},
            words={'get stuck':dict(term='Get stuck',meaning='被困',lessonId=ID,lineId=line)}))
        write(p,f'tingye.dictation.{ID}.{line}',dict(text='Earlier draft',correct=False))
        write(p,'tingye.intensive.v1.ab.'+ID,[dict(start=1.5,end=3.0)])
        old=dict(status='done',id='old',paperId=exam,choices=[0],finishedAt=12345678)
        key='tingye.exam.result.v1.'+exam
        write(p,key,old)
        p.reload(wait_until='networkidle')
        backup=export_from(p)
        expect(p.locator('[data-backup-state]')).to_contain_text('未写入备份')
        assert read(p,key)==old
        data=json.loads(backup['buffer'])['data']
        assert ID in data['markers'] and ID in data['lessons']
        assert 'historical.'+ID+'.'+line in data['drills']
        assert not data['results']
        write(p,f'tingye.drills.dictation.{ID}.{line}',dict(text='Newer draft',values=[]))
        return backup,export_from(p)
    finally:
        ctx.close()

def check(browser,width):
    errors=[]
    file,second=saved_device(browser,width,errors)
    ctx,p=profile(browser,width,errors)
    try:
        old=dict(status='active',paperId='unavailable-paper',id='old-run',choices=[None])
        write(p,EXAM,old)
        p.reload(wait_until='networkidle')
        # 手机系统选择器返回时页面重新可见，与大文件读取重叠，不应吞掉预览或文件节点。
        p.evaluate("""()=>{
          const read=File.prototype.arrayBuffer;
          window.picker=document.querySelector('[data-file]');
          File.prototype.arrayBuffer=async function(...args){
            File.prototype.arrayBuffer=read;
            await new Promise(r=>window.releaseRead=r);
            return read.apply(this,args);
          };
        }""")
        p.locator('[data-file]').set_input_files(file)
        p.wait_for_function('()=>!!window.releaseRead')
        p.evaluate("()=>document.dispatchEvent(new Event('visibilitychange'))")
        p.wait_for_timeout(430)
        expect(p.locator('[data-backup=restore]')).to_be_disabled()
        assert p.evaluate("()=>window.picker===document.querySelector('[data-file]')")
        p.evaluate('()=>window.releaseRead()')
        expect(p.locator('.backup-preview')).to_contain_text('无法恢复的旧模考')
        assert not (read(p,STUDY) or {}).get('words')
        p.screenshot(path=OUT/f'retry-archive-{width}.png')
        p.locator('[data-apply-study]').click()
        expect(p.locator('#dialog')).not_to_be_visible()
        assert read(p,EXAM)==old and 'get stuck' in read(p,STUDY)['words']
        # 再次导入新版本草稿。旧版已有听写不能被另一种键名的记录盖住。
        p.locator('[data-file]').set_input_files(second)
        expect(p.locator('.backup-preview')).to_contain_text('保留本机 1 句听写')
        expect(p.locator('.backup-preview')).to_contain_text('2 条草稿或核对记录')
        expect(p.locator('[data-apply-study]')).to_have_count(0)
        p.keyboard.press('Escape')
        p.goto(BASE+'/#studio')
        expect(p.locator('#studio')).to_be_visible()
        p.locator('#study-tools summary').click()
        p.locator('[data-act=notes]').click()
        expect(p.locator('#note-form textarea')).to_have_value('recorded note')
        p.keyboard.press('Escape')
        p.locator('#study-tools summary').click()
        p.locator('[data-act=dictate-line]').click()
        expect(p.locator('[data-text]')).to_have_value('Earlier draft')
        p.locator('dialog.ld-dialog [data-do=close]').click()
        p.locator('#listen-mode').select_option('intensive')
        expect(p.locator('[data-ls=history]')).to_be_enabled()
        assert p.locator('[data-ls=history] option').count()>=2
        assert p.locator('#audio').evaluate('e=>e.muted') and p.evaluate('()=>!mediaQA.microphone')
        assert not errors,errors
        print(width,'legacy notes, dictation, A–B, phrase, old exam, visibility race OK',flush=True)
    finally:
        ctx.close()

def shared_question(browser,width):
    # 从两个干净设备直接操作首页的真实免费样题，学生从不接触人为构造的答案或记分。
    errors=[]
    def first(p):
        p.goto(BASE+'/#studio')
        p.locator('#studio:not([hidden]) .q-prompt').wait_for(state='attached')
        if not p.locator('[data-option]').first.is_visible():
            p.locator('[data-act=jump-question]').click()
        expect(p.locator('.q-prompt')).to_be_visible()
    source,p=profile(browser,width,errors)
    try:
        first(p)
        p.locator('[data-option="1"]').click()
        p.locator('[data-act=submit]').click()
        expect(p.locator('.answer-review')).to_be_visible()
        p.goto(BASE+'/#progress')
        file=export_from(p)
    finally:
        source.close()
    target,p=profile(browser,width,errors)
    try:
        first(p)
        p.locator('[data-option="3"]').click()
        p.wait_for_function("id=>JSON.parse(localStorage.getItem('tingye.study.v1'))?.lessons?.[id]?.drafts?.q1===3",arg=ID)
        p.goto(BASE+'/#progress')
        p.locator('[data-file]').set_input_files(file)
        expect(p.locator('.backup-preview')).to_contain_text('保留本机 1 道精听题的作答或草稿')
        if p.locator('[data-apply-study]').is_visible():
            p.locator('[data-apply-study]').click()
        else:
            p.keyboard.press('Escape')
        expect(p.locator('#dialog')).not_to_be_visible()
        first(p)
        expect(p.locator('.answer-review')).to_have_count(0)
        expect(p.locator('[data-option="3"]')).to_have_attribute('aria-pressed','true')
        expect(p.locator('[data-act=submit]')).to_be_enabled()
        p.locator('[data-act=submit]').click()
        expect(p.locator('.answer-review strong')).to_have_text('答对了')
        assert not errors,errors
        print(width,'shared question kept a blind local draft across devices OK',flush=True)
    finally:
        target.close()

def read_only(browser,width):
    # 模拟旧设备还能读取已保存记录、写入却已超额，成绩停留在交卷后尚未归档的中间状态。
    errors=[]
    ctx,p=profile(browser,width,errors)
    try:
        exam=p.evaluate("""async()=>{
            const row=(await(await fetch('/api/library?view=study')).json()).find(l=>l.exam);
            return {paperId:row.id,id:'pending-1',status:'done',pendingStudy:true,owner:'PRIVATE',
              choices:row.questions.map(()=>null),finishedAt:Date.now()};
        }""")
        old={'words':{'draft':{'term':'draft','meaning':'草稿'}}}
        write(p,STUDY,old)
        write(p,EXAM,exam)
        # 同时阻断刷新前 pagehide 的自动存盘和刷新后新页面的写入。
        block="""Storage.prototype.setItem=function(){throw new DOMException('quota','QuotaExceededError')}"""
        p.evaluate('()=>{'+block+'}')
        p.add_init_script(block)
        p.reload(wait_until='networkidle')
        downloads=[]
        p.on('download',lambda file:downloads.append(file))
        p.locator('[data-backup=save]').click()
        expect(p.locator('.backup-preview')).to_contain_text('未保存的作答')
        expect(p.locator('.backup-preview')).to_contain_text('待归档')
        p.keyboard.press('Escape')
        assert not downloads and read(p,STUDY)==old and read(p,EXAM)==exam,(len(downloads),read(p,STUDY),read(p,EXAM))
        p.locator('[data-backup=save]').click()
        p.locator('[data-saved-only]').wait_for()
        p.screenshot(path=OUT/f'retry-readonly-{width}.png')
        with p.expect_download() as event:
            p.locator('[data-saved-only]').click()
        backup=event.value.path().read_bytes()
        data=json.loads(backup)['data']
        assert data['words']==old['words'] and data['results'][exam['paperId']]['id']==exam['id']
        assert b'PRIVATE' not in backup and b'pendingStudy' not in backup
        p.locator('[data-file]').set_input_files(dict(name='archive.json',mimeType='application/json',buffer=backup))
        expect(p.locator('[data-backup-state]')).to_contain_text('已暂停导入')
        assert read(p,STUDY)==old and read(p,EXAM)==exam
        assert not errors,errors
        print(width,'read-only storage and interrupted exam archive OK',flush=True)
    finally:
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as runtime:
        browser=runtime.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in WIDTHS:
                check(browser,width)
                shared_question(browser,width)
                read_only(browser,width)
        finally:
            browser.close()
