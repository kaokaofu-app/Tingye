"""只在隔离浏览器测试监听模考。用真实本机题组、合成作答，模拟三处存储失败与跨窗接管。"""
from learning import BASE,OUT,context
from playwright.sync_api import sync_playwright,expect
import json

with sync_playwright() as w:
    browser=w.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
    lessons=browser.new_context().request.get(BASE+'/api/library?view=study').json()
    paper=next(row for row in lessons if row.get('exam'))
    study=paper['id']
    size=len(paper['questions'])
    def seed(page,updates=None):
        page.goto(BASE+'/icon.svg')
        page.evaluate("""([id,n,patch])=>{
          const run={id:'exam-qa',paperId:id,status:'active',owner:'other',choices:Array(n).fill(null),flags:Array(n).fill(false),
            cursor:0,heardTo:0,startedAt:Date.now()-5500,endsAt:Date.now()+600000,...patch};
          localStorage.setItem('tingye.exam.v1',JSON.stringify(run));
          if(run.status==='done')localStorage.setItem('tingye.exam.result.v1.'+id,JSON.stringify(run));
        }""",[study,size,updates or {}])
        page.goto(BASE+'/#exam')
    def stored(page):
        return page.evaluate("""id=>{
          const answers=JSON.parse(localStorage.getItem('tingye.study.v1'))?.lessons?.[id]?.answers||{};
          return {ui:document.querySelector('[data-exam-phase]')?.dataset.examPhase,
              current:JSON.parse(localStorage.getItem('tingye.exam.v1'))?.status,
              result:JSON.parse(localStorage.getItem('tingye.exam.result.v1.'+id))?.status,
              answers:Object.keys(answers).length,attempts:Object.values(answers).map(q=>q.attempts),
              retry:!!sessionStorage.getItem('tingye.exam.recover.v1')};
        }""",study)
    def fail_storage(page,kind):
        page.evaluate("""which=>{
          const old=Storage.prototype.setItem;
          Storage.prototype.setItem=function(key,value){
            if((which==='current'&&key==='tingye.exam.v1'&&JSON.parse(value).status==='done')||
                (which==='result'&&key.startsWith('tingye.exam.result.v1.'))||
                (which==='study'&&key==='tingye.study.v1')||
                (which==='all'&&this===localStorage))throw new DOMException('No space','QuotaExceededError');
            return old.call(this,key,value);
          };
          window.restoreWrite=()=>{Storage.prototype.setItem=old};
        }""",kind)
    def done(page):
        expect(page.locator('[data-exam-phase=done]')).to_be_visible()
        result=stored(page)
        assert result=={'ui':'done','current':'done','result':'done','answers':size,'attempts':[1]*size,'retry':False},result
    errors=[]
    for kind in ['normal','current','result','study','all','manual-retry']:
        ctx,p=context(browser,1366)
        p.on('pageerror',lambda err:errors.append(str(err)))
        p.route('**/*.mp3',lambda r:r.abort())
        try:
            seed(p)
            expect(p.locator('[data-exam-action=submit]')).to_be_disabled()
            p.locator('[data-exam-action=resume]').click()
            expect(p.locator('[data-exam-action=submit]')).to_be_enabled()
            fail_storage(p,'all' if kind=='manual-retry' else kind)
            p.locator('[data-exam-action=submit]').click()
            p.locator('[data-exam-action=confirm]').click()
            expect(p.locator('[data-exam-phase=done]')).to_be_visible()
            if kind=='normal':done(p)
            else:
                expect(p.locator('[data-exam-action=save-again]')).to_be_visible()
                assert stored(p)['retry']
            if kind=='manual-retry':
                p.evaluate('window.restoreWrite()')
                p.locator('[data-exam-action=save-again]').click()
                done(p)
            p.reload()
            done(p)
            p.reload()
            done(p)
            print(kind,'recovery OK')
        except Exception:
            print(kind,stored(p),errors)
            p.screenshot(path=OUT/f'failed-{kind}.png')
            raise
        finally:ctx.close()
    for patch in [{'status':'done','finishedAt':'broken'},{'flags':{}},{'choices':[6]*size},
                  {'endsAt':'never'},{'startedAt':0,'endsAt':1}]:
        ctx,p=context(browser,390)
        p.on('pageerror',lambda err:errors.append(str(err)))
        seed(p,patch)
        expect(p.locator('[data-exam-phase=ready]')).to_be_visible()
        assert p.evaluate("!!localStorage.getItem('tingye.exam.v1')")
        ctx.close()
    assert not errors,errors
    print('5 malformed attempts guarded, originals preserved')
    browser.close()
