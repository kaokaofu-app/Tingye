"""本机听力验收。python tests/browser/listening.py http://127.0.0.1:18778 <报告目录> [宽度...]

完整题库中用 2020 示范卷，浏览器与播放器双重静音。阻断外网、模型、取麦克风，
画中画强制拒绝以检查网页字幕回退；不触碰用户的浏览器档案或本机音量。
"""
import json
import os
import sys
import time
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright

BASE=sys.argv[1].rstrip('/')
if urlsplit(BASE).hostname not in ('localhost','127.0.0.1','::1'):
    raise ValueError('只测试本机实例')
OUT=Path(sys.argv[2]);OUT.mkdir(parents=True,exist_ok=True)
WIDTHS=list(map(int,sys.argv[3:])) or [1366,768,390,320]
ID='cet4-2020-12-1-n1'
SETUP="""
const realPlay=HTMLMediaElement.prototype.play;
window.mediaQA={plays:0,microphone:0,reject:false};
HTMLMediaElement.prototype.play=function(...args){
  this.muted=true;this.defaultMuted=true;
  if(!this.muted)throw Error('拒绝非静音播放');
  if(mediaQA.reject){mediaQA.reject=false;return Promise.reject(new DOMException('blocked','NotAllowedError'));}
  mediaQA.plays++;return realPlay.apply(this,args);
};
if(navigator.mediaDevices)navigator.mediaDevices.getUserMedia=async()=>{
  mediaQA.microphone++;throw new DOMException('no mic','NotAllowedError');
};
if(window.documentPictureInPicture)window.documentPictureInPicture.requestWindow=async()=>{
  throw new DOMException('blocked','NotAllowedError');
};
document.addEventListener('DOMContentLoaded',()=>{
  for(const node of document.querySelectorAll('audio,video'))node.muted=true;
});
"""

def wait(page,check,seconds=8):
    deadline=time.monotonic()+seconds
    while not page.evaluate('()=>Boolean('+check+')'):
        if time.monotonic()>deadline:raise AssertionError(check)
        page.wait_for_timeout(40)

def check(browser,width):
    phone=width<600 or width==844
    ctx=browser.new_context(viewport={'width':width,'height':{320:640,844:390,1024:768}.get(width,850)},
      is_mobile=phone,has_touch=phone,reduced_motion='reduce',locale='zh-CN')
    ctx.add_init_script(SETUP)
    # 可选的本地 axe-core 文件，不下载脚本，不放宽被测页面的 CSP。
    if os.environ.get('LISTEN_AXE'):ctx.add_init_script(path=os.environ['LISTEN_AXE'])
    theme='dark' if width in (768,320) else 'light'
    look='warm' if width in (768,390) else 'workspace'
    ctx.add_init_script(f"localStorage.setItem('tingye.theme','{theme}');localStorage.setItem('tingye.look','{look}');")
    errors=[];report={'width':width,'theme':theme,'look':look,'screens':{},'errors':errors}
    ctx.route('**/*',lambda r:r.continue_() if r.request.url.startswith(BASE+'/') and '/api/explain' not in r.request.url else r.abort())
    p=ctx.new_page();p.set_default_timeout(8000)
    p.on('pageerror',lambda error:errors.append(str(error)))
    def loc(selector):return p.locator(selector)
    def click(selector):
        node=loc(selector)
        if phone:node.tap()
        else:node.click()
    def mode(value):
        loc('#listen-mode').select_option(value)
        expect(loc('#listen-mode')).to_have_value(value)
        if value=='intensive':expect(loc('#listening-session')).to_be_visible()
        elif value!='reading':expect(loc('dialog.ld-dialog h2')).to_be_visible()
    def close():
        if phone:click('[data-do=close]')
        else:p.keyboard.press('Escape')
        expect(loc('dialog.ld-dialog')).not_to_be_visible()
        expect(loc('#listen-mode')).to_have_value('reading')
    def grab(name,selector='dialog.ld-dialog'):
        data=loc(selector).evaluate("""e=>({width:e.clientWidth,content:e.scrollWidth,height:e.clientHeight,
          fullHeight:e.scrollHeight,doc:document.documentElement.scrollWidth,win:innerWidth})""")
        report['screens'][name]=data
        assert data['content']<=data['width']+1 and data['doc']<=data['win']+1,(name,data)
        p.screenshot(path=OUT/f'listen-{width}-{name}.png')
        if os.environ.get('LISTEN_AXE'):
            data['axe']=loc(selector).evaluate("""async e=>{
              const result=await axe.run(e,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
              return result.violations.map(v=>[v.id,v.nodes.slice(0,2).map(n=>[n.target,n.failureSummary])]);
            }""")
            if data['axe']:print('axe',width,name,[r[0] for r in data['axe']],flush=True)
    def sound():
        wait(p,'document.querySelector("#audio").readyState>=2 && !document.querySelector("#audio").paused')
        assert p.evaluate('document.querySelector("#audio").muted')
    def paused():wait(p,'document.querySelector("#audio").paused')
    def study_range(value):
        if not loc('#reading-settings').evaluate('el=>el.open'):click('#reading-settings summary')
        loc('#training-range').select_option(value)
        if loc('#reading-settings').evaluate('el=>el.open'):click('#reading-settings summary')
    try:
        p.goto(BASE+'/#bank',wait_until='domcontentloaded')
        loc('#library-search').fill('狮子鱼')
        click('#bank-items [data-act=open-lesson][data-lesson="'+ID+'"]')
        expect(loc('#studio')).to_be_visible()
        assert p.evaluate('document.querySelector("#audio").muted')
        source=p.evaluate("async id=>(await(await fetch('/api/library/'+id)).json()).sentences",ID)
        ref=source[0]['en']
        expect(loc('.sentence[data-line="0"]')).to_contain_text(ref[:15])
        grab('reading','#sentences')

        # 首次使用拒绝自动播放，随后模拟临时断网。弹窗内应有可读反馈且不丢当前题。
        mode('blind')
        d='dialog.ld-dialog '
        grab('blind')
        n=loc('.ld-gap').count();assert n>0
        click(d+'[data-do=hint]');expect(loc('.ld-gap')).to_have_count(n-1)
        click(d+'[data-do=reveal]');expect(loc('.ld-sentence')).to_have_text(ref)
        click(d+'[data-do=reveal]');expect(loc('.ld-gap')).to_have_count(n-1)
        p.evaluate('mediaQA.reject=true');click(d+'[data-do=play]')
        expect(loc('.ld-audio-error')).to_be_visible()
        if width>=1024:
            p.route('**/*.mp3*',lambda r:r.abort())
            click(d+'[data-do=play]')
            wait(p,'document.querySelector("#audio").error')
            expect(loc('.ld-audio-error')).to_be_visible()
            grab('offline')
            p.unroute('**/*.mp3*')
        click(d+'[data-do=play]');sound()
        expect(loc('.ld-audio-error')).not_to_be_visible()
        assert loc('#media-error').evaluate('e=>e.hidden')
        click(d+'[data-do=toggle]');paused();close()

        mode('choice')
        grab('choice')
        pool=sorted(map(int,loc('[data-do=word]').evaluate_all('els=>els.map(el=>el.dataset.i)')))
        first=f'[data-do=word][data-i="{pool[0]}"]'
        click(first);expect(loc(first)).to_be_disabled()
        click('[data-do=slot][data-i="0"]');expect(loc(first)).to_be_enabled()
        for index in pool:click(f'[data-do=word][data-i="{index}"]')
        click('[data-do=check]');expect(loc('.ld-feedback')).to_contain_text('全部填对')
        close();mode('choice')
        expect(loc('[data-do=word]:disabled')).to_have_count(len(pool))
        close()

        mode('cloze')
        click('.ld-settings:not(.ld-audio) summary')
        loc('[data-setting=level]').select_option('custom')
        percent=loc('[data-setting=percent]')
        percent.fill('10');percent.press('Tab')
        expect(loc('[data-blank]')).to_have_count(2)
        click('.ld-settings:not(.ld-audio) summary')
        loc('[data-blank="0"]').fill('misspelled')
        loc('[data-blank="0"]').press('Enter')
        expect(loc('[data-blank][aria-invalid=true]')).to_have_count(2)
        grab('cloze')
        close();mode('cloze')
        expect(loc('[data-blank="0"]')).to_have_value('misspelled')
        # 读取可见文本中的占位次序，和本机真实原稿比对，避免测试依赖某一随机顺序。
        target=loc('.ld-sentence').evaluate("""(el,ref)=>{
            const word=s=>s.match(/[A-Za-z]+/g)||[], tokens=word(ref), result=[];
            let n=0;
            for(const child of el.childNodes){
              if(child.nodeType===3)n+=word(child.textContent).length;
              else if(child.matches('input'))result.push(tokens[n++]);
            }
            return result;
        }""",ref)
        for i,v in enumerate(target):loc('[data-blank]').nth(i).fill(v)
        click('[data-do=check]');expect(loc('.ld-feedback')).to_contain_text('全部填对')
        close()

        study_range('question');mode('dictation')
        expect(loc('[data-pick]')).to_have_count(2)
        click('[data-do=all]');expect(loc('[data-do=start]')).to_be_disabled()
        click('[data-pick="0"]');click('[data-do=start]');sound()
        click(d+'[data-do=toggle]');paused()
        expect(loc('[data-text]')).to_have_value('')
        click('[data-do=check]');expect(loc('.ld-feedback')).to_contain_text('先写')
        p.evaluate("""()=>{window.store=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){
          if(k.startsWith('tingye.drills.dictation.'))throw new DOMException('quota','QuotaExceededError');
          return store.call(this,k,v);
        }}""")
        loc('[data-text]').fill(ref.replace('poisonous ',''))
        expect(loc('.ld-unsaved')).to_be_visible()
        p.evaluate('()=>{Storage.prototype.setItem=window.store;}')
        click('[data-do=save]');expect(loc('.ld-unsaved')).not_to_be_visible()
        loc('[data-text]').press('Control+Enter')
        expect(loc('.ld-feedback')).to_have_text('漏写 poisonous')
        grab('dictation')
        loc('[data-text]').fill(ref)
        click('[data-do=finish]');expect(loc('dialog.ld-dialog h3')).to_contain_text('未核对')
        click('[data-do=resume]');expect(loc('[data-text]')).to_have_value(ref)
        click('[data-do=check]');expect(loc('.ld-feedback')).to_contain_text('整句写对了')
        click('[data-do=finish]');expect(loc('dialog.ld-dialog h3')).to_contain_text('已完成')
        expect(loc('dialog.ld-dialog')).to_contain_text('100%')
        close()
        click('#study-tools summary');click('[data-act=dictate-line]')
        expect(loc('[data-text]')).to_have_value(ref)
        expect(loc('[data-do=next]')).to_be_disabled()
        close()

        # 本题只有两句依据。先跟读，再测试 A–B 跨句和退出后范围恢复。
        mode('intensive')
        s='#listening-session '
        expect(loc(s+'[data-ls=position]')).to_contain_text('依据 1 / 2')
        loc(s+'summary').first.click()
        loc('[data-ls=speed]').select_option('2')
        loc('[data-ls=repeat]').select_option('1')
        loc('[data-ls=auto]').uncheck()
        loc('[data-ls=split]').check()
        expect(loc('[data-ls=position]')).to_contain_text('片段')
        loc('[data-ls=split]').uncheck()
        loc(s+'summary').first.click()
        loc('[data-ls=shadow]').check()
        grab('intensive','#listening-session')
        loc('[data-ls=heading]').focus()
        p.keyboard.press('Space');sound()
        wait(p,'document.querySelector("[data-ls=original] .word-now")')
        expect(loc('[data-ls=status]')).to_have_text('请跟读',timeout=7500)
        paused()
        click(s+'[data-do=toggle]')
        expect(loc('[data-ls=status]')).to_have_text('已暂停等待')
        stable=loc('[data-ls=countdown]').inner_text()
        p.wait_for_timeout(320);assert loc('[data-ls=countdown]').inner_text()==stable
        grab('shadow','#listening-session')
        click(s+'[data-do=toggle]');expect(loc('[data-ls=status]')).to_have_text('请跟读')
        if width>=1024:expect(loc('[data-ls=status]')).to_have_text('本句复听完成',timeout=6200)
        else:click(s+'[data-do=skip]')
        expect(loc('[data-ls=status]')).to_have_text('本句复听完成')
        loc('[data-ls=heading]').focus()
        p.keyboard.press('ArrowRight');expect(loc('[data-ls=position]')).to_contain_text('依据 2 / 2')
        p.keyboard.press('ArrowLeft');expect(loc('[data-ls=position]')).to_contain_text('依据 1 / 2')
        loc(s+'summary').last.click()
        click(s+'[data-do=mark]');click(s+'[data-do=mark]')
        expect(loc('[data-ls=status]')).to_contain_text('0.25')
        loc('[data-ls=progress]').press('PageUp');click(s+'[data-do=mark]');sound()
        click(s+'[data-do=toggle]');paused()
        expect(loc('[data-ls=history]')).to_be_enabled()
        click(s+'[data-do=exit-range]')
        expect(loc('[data-ls=position]')).to_contain_text('依据')
        if phone:click(s+'[data-do=exit]')
        else:p.keyboard.press('Escape')
        expect(loc('#listen-mode')).to_have_value('reading')
        mode('intensive');expect(loc('[data-ls=shadow]')).to_be_checked()
        if width>=1024:
            # 切换模式必须清理等待定时器，不能突然恢复原声，也不能带入另一个题组。
            loc('[data-ls=shadow]').uncheck()
            loc(s+'summary').first.click()
            loc('[data-ls=repeat]').select_option('2')
            loc('[data-ls=interval]').select_option('2')
            loc(s+'summary').first.click()
            loc('[data-ls=progress]').press('End')
            click(s+'[data-do=toggle]')
            expect(loc('[data-ls=status]')).to_have_text('等待继续播放')
            plays=p.evaluate('mediaQA.plays')
        click(s+'[data-do=exit]');paused()
        if width>=1024:
            p.wait_for_timeout(2250)
            assert p.evaluate('mediaQA.plays')==plays

        # 在禁用画中画时仍能用网页字幕；关键词可用弯引号或全角输入。
        click('#playback-settings summary');click('[data-act=captions]')
        caption='[data-listening-captions] '
        expect(loc('[data-listening-captions]')).to_be_visible()
        click(caption+'[aria-label="下一句"]')
        expect(loc(caption+'[lang=en]')).to_have_text(source[1]['en'])
        click(caption+'[aria-label="放大字号"]');click(caption+'[aria-label="收起字幕"]')
        expect(loc(caption+'[lang=en]')).not_to_be_visible()
        click(caption+'[aria-label="展开字幕"]')
        grab('captions','[data-listening-captions]')
        p.keyboard.press('Escape')
        expect(loc('[data-listening-captions]')).not_to_be_attached()
        click('#reading-settings summary');click('[data-reading=search]')
        loc('#transcript-query').fill("ＴＨＡＴ'S")
        expect(loc('#transcript-count')).to_contain_text('1 句')
        loc('#transcript-query').press('ArrowDown');p.keyboard.press('Enter')
        word='.sentence[data-line="5"]'
        expect(loc(word)).to_be_focused()
        p.keyboard.press('ArrowRight');p.keyboard.press('ArrowRight')
        expect(loc('#word-navigation-status')).to_have_text('being')
        p.keyboard.press('Shift+F10')
        expect(loc('#word-term')).to_have_value('being')
        p.keyboard.press('Escape')
        expect(loc('#dialog')).not_to_be_visible()
        report['media']=p.evaluate('mediaQA')
        assert report['media']['microphone']==0 and report['media']['plays']>=3
        assert not errors,errors
        assert not any(record.get('axe') for record in report['screens'].values()),'存在无障碍问题，详见本次 JSON 报告'
        report['passed']=True
        print(width,'OK',report['media'],flush=True)
    except Exception:
        p.screenshot(path=OUT/f'listen-{width}-failure.png')
        raise
    finally:
        (OUT/f'listen-{width}.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf8')
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for w in WIDTHS:check(browser,w)
        finally:browser.close()
