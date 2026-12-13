"""整卷、全真模考并行验收。只用真实入口、按钮和客户端秒表，不改时钟和本地记录。

python tests/browser/exam_overlap.py http://127.0.0.1:18830 <本地报告目录> [1366 390 320 768]
"""
import json
import re
import time
from urllib.parse import urljoin
from playwright.sync_api import expect, sync_playwright
from learning import BASE, OUT, WIDTHS, PAPER, KEY, context

CURRENT='tingye.exam.v1'
OTHER='cet4-2021-12-2'
ESSAY='My paper draft belongs to the paper where I wrote it.'
SETUP="""
window.sampledAudio=[];
window.examPlayCalls=0;
const NativeAudio=window.Audio;
window.Audio=function(...args){
  const a=new NativeAudio(...args);a.muted=true;a.defaultMuted=true;sampledAudio.push(a);return a;
};
const play=HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play=function(...args){
  window.examPlayCalls++;
  this.muted=true;this.defaultMuted=true;
  if(!this.muted)throw Error('拒绝非静音播放');
  if(!sampledAudio.includes(this))sampledAudio.push(this);
  return play.apply(this,args);
};
document.addEventListener('play',e=>{
  e.target.muted=true;
  if(!sampledAudio.includes(e.target))sampledAudio.push(e.target);
},true);
if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{throw Error('禁止录音')};
"""

def read(page,key):
    return page.evaluate('k=>JSON.parse(localStorage.getItem(k))',key)

def elapsed(page):
    # 桌面和手机显示同一时钟。用实际页面上渲染的秒数与交卷后写入的精确用时双重核对。
    value=page.locator('.time-mobile').first.text_content()
    parts=re.search(r'\d+(?::\d\d){1,2}',value).group().split(':')
    return sum(int(v)*60**i for i,v in enumerate(reversed(parts)))

def set_choice(page,i):
    option=page.locator('#q1 button[aria-pressed]').nth(i)
    option.click()
    expect(option).to_have_attribute('aria-pressed','true')

def start_audio(page):
    audio=page.locator('audio[aria-label="整卷听力原声"]')
    audio.scroll_into_view_if_needed()
    audio.evaluate('a=>{a.defaultMuted=true;a.muted=true}')
    audio.focus()
    page.keyboard.press('Space')
    page.wait_for_timeout(350)
    if audio.evaluate('a=>a.paused'):
        audio.click(position={'x':20,'y':26})
    page.wait_for_function("()=>sampledAudio.some(a=>a.muted&&!a.paused&&a.currentTime>.05)")

def paused(page):
    return page.evaluate("()=>sampledAudio.every(a=>a.paused)&&Array.from(document.querySelectorAll('audio')).every(a=>a.paused)")

def exam_click(page,action):
    page.locator(f'[data-exam-action="{action}"]:visible').first.click()

def select_paper(page):
    pick=page.locator('[data-exam-pick]')
    if pick.input_value()!=PAPER+'-full':
        pick.select_option(PAPER+'-full')

def deny_start(page,point):
    # 在浏览器的存储接口上注入一次故障窗口。只拒绝目标写入，绝不伪造记录或推进时钟。
    page.evaluate("""point=>{
        const old=Storage.prototype.setItem;
        window.restoreStorage=()=>{Storage.prototype.setItem=old};
        Storage.prototype.setItem=function(k,v){
          if(k==='tingye.exam.v1'){
            const next=JSON.parse(v);
            if(next.status==='active' && (point==='pointer'||next.startedAt>0)){
              throw new DOMException('quota','QuotaExceededError');
            }
          }
          return old.call(this,k,v);
        }
    }""",point)

def timer_failed(page):
    select_paper(page)
    deny_start(page,'timer')
    exam_click(page,'start')
    expect(page.locator('.exam-sound-strip[data-state=storage]')).to_be_visible()
    expect(page.locator('[data-exam-question]:visible')).to_have_count(0)
    expect(page.locator('[data-exam-choice="0"]').first).to_be_disabled()
    expect(page.locator('[data-exam-action=resume]')).to_be_visible()
    expect(page.locator('[data-exam-action=cancel-load]')).to_be_visible()
    assert paused(page)
    current=read(page,CURRENT)
    assert current['status']=='active' and current['startedAt']==0 and current['endsAt']==0
    return current['id']

def start_exam(page,action='start'):
    if action=='start':select_paper(page)
    exam_click(page,action)
    page.locator('[data-exam-phase=active]').wait_for()
    page.wait_for_function("()=>sampledAudio.some(a=>a.muted&&!a.paused&&a.currentTime>.05)")
    page.locator('[data-exam-question="0"] label').nth(1).click()
    exam=read(page,CURRENT)
    assert exam['choices'][0]==1 and exam['startedAt']>0
    return exam

def finish_exam(page,width,initial):
    page.bring_to_front()
    current=read(page,CURRENT)
    for key in ['id','startedAt','endsAt','choices']:
        assert initial[key]==current[key],key
    if width<=760:exam_click(page,'open-card')
    exam_click(page,'submit')
    exam_click(page,'confirm')
    page.locator('[data-exam-phase=done]').wait_for()
    assert paused(page)
    result=read(page,'tingye.exam.result.v1.'+PAPER+'-full')
    assert result['id']==initial['id'] and result['choices'][0]==1
    return result

def blocked(page):
    lock=page.locator('[data-practice-exam-lock]')
    expect(lock).to_be_visible()
    back=lock.locator('a[href="/#exam"]')
    expect(back).to_have_accessible_name(re.compile('返回模考'))
    # 顶层原生对话框即便被遮住，也可能拦截锁提示上的操作。
    back.click(trial=True)
    for selector in ['#q1','#draft-writing','#report','dialog[open]','.review-tools','audio']:
        expect(page.locator(selector+':visible')).to_have_count(0)
    assert paused(page)
    assert page.evaluate("()=>document.documentElement.scrollWidth<=innerWidth+1")
    return back

def unblocked(page,selector='#q1'):
    expect(page.locator('[data-practice-exam-lock]')).not_to_be_visible()
    expect(page.locator(selector)).to_be_visible()
    expect(page.locator('dialog[open]:visible')).to_have_count(0)
    assert paused(page)

def before_submit(page):
    page.get_by_role('button',name='交卷并查看结果',exact=True).click()
    page.get_by_role('button',name='确认交卷',exact=True).wait_for()

def submit(page):
    before_submit(page)
    page.get_by_role('button',name='确认交卷',exact=True).click()
    page.locator('#report').wait_for()

def exercise(browser,width,report):
    ctx,paper=context(browser,width)
    issues=[]
    def tab(path,p=None):
        p=p or ctx.new_page()
        p.set_default_timeout(9000)
        p.add_init_script(SETUP)
        p.on('pageerror',lambda ex:issues.append(str(ex)))
        p.goto(urljoin(BASE+'/',path),wait_until='domcontentloaded')
        return p
    def capture(p,step):
        p.screenshot(path=OUT/f'exam-overlap-{width}-{step}.png')
    try:
        tab('/#papers',paper)
        paper.locator('.archive-search input').fill('2021年12月 CET-4 第一套')
        link=paper.locator('.volume-link')
        expect(link).to_have_count(1)
        direct=link.get_attribute('href')
        link.click()
        set_choice(paper,0)
        paper.locator('#draft-writing').fill(ESSAY)
        mock=tab('/#exam')
        # 活动指针都不能写时必须留在准备页，不能播放出一场其他窗口毫不知情的模考。
        select_paper(mock)
        deny_start(mock,'pointer')
        exam_click(mock,'start')
        expect(mock.locator('[data-exam-start-error]')).to_be_visible()
        expect(mock.locator('[data-exam-phase=ready]')).to_be_visible()
        assert read(mock,CURRENT) is None and paused(mock)
        assert mock.evaluate('()=>window.examPlayCalls')==0
        unblocked(paper)
        capture(mock,'start-denied')
        mock.evaluate('()=>restoreStorage()')
        report['initialDenied']=True
        # 第一次真正开始计时时写入失败，必须允许取消本次待开始状态，恢复普通卷。
        pending=timer_failed(mock)
        blocked(paper)
        capture(mock,'timer-denied')
        mock.evaluate('()=>restoreStorage()')
        exam_click(mock,'cancel-load')
        expect(mock.locator('[data-exam-phase=ready]')).to_be_visible()
        assert (read(mock,CURRENT) or {}).get('status')!='active'
        unblocked(paper)
        expect(paper.locator('#draft-writing')).to_have_value(ESSAY)
        report['cancelAfterTimerError']=True
        start_audio(paper)
        before=elapsed(paper)
        beginning=time.monotonic()
        initial=start_exam(mock)
        assert initial['id']!=pending
        blocked(paper)
        locked_at=time.monotonic()
        capture(paper,'blocked')
        # 重新打开直达链接也不能绕过同源模考。返回主站只展示原场次，不应抢占音频或清空试次。
        # 模拟首次访问恰好失联，无法核对时不能先请求题面或呈现可答控件。
        cold=ctx.new_page()
        offline=True
        requests=[]
        cold.on('request',lambda r:requests.append(r.url.removeprefix(BASE)))
        def timing(route):
            if offline:route.fulfill(status=503,content_type='application/json',body='{}')
            else:route.continue_()
        cold.route(BASE+'/api/library?view=timing',timing)
        tab(direct,cold)
        retry=cold.locator('[data-practice-exam-lock] button')
        expect(retry).to_be_visible()
        blocked(cold)
        capture(cold,'offline')
        offline=False
        with cold.expect_response(lambda r:r.url==BASE+'/api/library?view=timing' and r.ok):
            retry.click()
        expect(retry).not_to_be_visible()
        back=blocked(cold)
        assert not any(url.startswith(('/api/papers/','/api/library/')) for url in requests),requests
        report['offlineRetry']=True
        back.click()
        expect(cold.locator('[data-exam-phase=active]')).to_be_visible()
        expect(cold.locator('[data-exam-choice="0"]').first).to_be_disabled()
        assert paused(cold)
        cold.close()
        # 让两个实时时钟至少跨过三次秒表刷新，不用修改系统时间或浏览器时钟。
        mock.wait_for_timeout(3100)
        assert paused(paper)
        assert read(paper,KEY) is None or read(paper,KEY).get('result') is None
        resume_at=time.monotonic()
        result=finish_exam(mock,width,initial)
        unblocked(paper)
        expect(paper.locator('#draft-writing')).to_have_value(ESSAY)
        expect(paper.locator('#q1 button[aria-pressed]').first).to_have_attribute('aria-pressed','true')
        after=elapsed(paper)
        unlocked=time.monotonic()
        allowed=(locked_at-beginning)+(unlocked-resume_at)+1.25
        assert before<=after<=before+allowed,(before,after,allowed)
        paper.bring_to_front()
        # 时钟按半秒渲染，前后台切换还可能延后一帧。只等待实际跳秒，不靠固定延时猜测。
        deadline=time.monotonic()+3.5
        while elapsed(paper)<=after and time.monotonic()<deadline:
            paper.wait_for_timeout(120)
        assert elapsed(paper)>after and paused(paper),(before,after,elapsed(paper),paused(paper))
        submit(paper)
        score=read(paper,KEY)['result']
        assert score['answers']['listening']['1']=='A' and score['drafts']['writing']==ESSAY
        assert read(mock,'tingye.exam.result.v1.'+PAPER+'-full')==result
        assert score['elapsedMs']/1000<=before+allowed+(time.monotonic()-unlocked)+.45
        report['parallel']={'before':before,'after':after,'blockedMs':round((resume_at-locked_at)*1000),
            'paperMs':score['elapsedMs'],'paperChoice':'A','mockChoice':'B'}
        print(width,'same paper, playback, timing, direct URL, independent results OK',report['parallel'],flush=True)
        # 已揭晓答案的成绩页、另一套卷的交卷确认窗都要暂停，不能将早先的确认当作本次提交。
        other=tab('/practice/index.html?paper='+OTHER)
        set_choice(other,2)
        other.locator('#draft-writing').fill(ESSAY)
        before_submit(other)
        mock.locator('[data-exam-action=prepare]').click()
        # 此次不取消，在同一场次上恢复。计时失败时就应保护普通卷及已揭晓的答案。
        pending=timer_failed(mock)
        blocked(paper)
        blocked(other)
        mock.evaluate('()=>restoreStorage()')
        next_session=start_exam(mock,'resume')
        assert next_session['id']==pending
        report['retryAfterTimerError']=True
        blocked(paper)
        blocked(other)
        capture(other,'confirmation-paused')
        paper.reload(wait_until='domcontentloaded')
        blocked(paper)
        finish_exam(mock,width,next_session)
        unblocked(paper,'#report')
        unblocked(other)
        assert read(paper,KEY)['result']==score
        expect(other.locator('#draft-writing')).to_have_value(ESSAY)
        expect(other.locator('#q1 button[aria-pressed]').nth(2)).to_have_attribute('aria-pressed','true')
        expect(other.locator('#report')).to_have_count(0)
        before_submit(other)
        other.get_by_role('button',name='取消',exact=True).click()
        expect(other.locator('dialog[open]:visible')).to_have_count(0)
        assert not issues,issues
        report['gradedAndConfirm']=True
        print(width,'graded paper shield, different paper confirmation, reload and restore OK',flush=True)
    except Exception:
        for i,p in enumerate(ctx.pages):
            capture(p,'failure-'+str(i))
        raise
    finally:
        report['errors']=issues
        (OUT/f'exam-overlap-{width}.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf8')
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in WIDTHS:exercise(browser,width,{})
        finally:
            browser.close()
