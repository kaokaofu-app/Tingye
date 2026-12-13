"""本机原声查词与生词本联测。仅在隔离的静音浏览器按回环端口运行。"""
from pathlib import Path
from urllib.parse import urlsplit
import json,sys,os
from playwright.sync_api import sync_playwright,expect

base=sys.argv[1].rstrip('/')
assert urlsplit(base).hostname in ('127.0.0.1','localhost','::1')
output=Path(sys.argv[2]); output.mkdir(exist_ok=True,parents=True)
widths=[int(v) for v in sys.argv[3:]] or [1366,390]
def check(browser,width):
    external,files,errors,fail=[],[],[],[False]
    ctx=browser.new_context(viewport={'width':width,'height':790},locale='zh-CN',reduced_motion='reduce',
        has_touch=width<600,is_mobile=width<600,service_workers='block',bypass_csp=bool(os.getenv('TINGYE_AXE_PATH')))
    ctx.add_init_script("""window.sounds=[];window.plays=[];
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(){
      this.muted=true; window.sounds.push(this);
      const value={src:this.src};
      this.addEventListener('playing',()=>{value.at=this.currentTime;value.muted=this.muted;window.plays.push(value)},{once:true});
      this.addEventListener('pause',()=>{value.end=this.currentTime},{once:true});
      return play.apply(this,arguments);
    }""")
    def route(r):
        u=r.request.url
        if not u.startswith((base+'/','blob:','data:')) or '/api/explain' in u:
            external.append(urlsplit(u).path)
            return r.abort()
        if 'exam-glosses-' in u:
            files.append(u)
            if fail[0]:fail[0]=False;return r.fulfill(status=503,body='temporary')
        return r.continue_()
    ctx.route('**/*',route)
    p=ctx.new_page()
    p.set_default_timeout(9800);p.on('pageerror',lambda e:errors.append(str(e)[:160]))
    def shot(tag):
        p.screenshot(path=output/f'{width}-{tag}.png')
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1 && document.querySelector("#dialog").scrollWidth<=document.querySelector("#dialog").clientWidth+1')
    loc=p.locator
    try:
        p.goto(base+'/#studio',wait_until='networkidle')
        token=loc('#sentences .sentence').first.locator('[data-word-index="1"]')
        expect(token).to_have_text('poisonous')
        assert not files
        loc('#reading-settings summary').click()
        loc('[data-reading=lookup]').click()
        fail[0]=width==320
        token.click()
        if width==320:
            p.get_by_role('button',name='重新查词').click()
        expect(loc('#word-meaning')).to_have_value('adj. 有毒的；有害的')
        expect(loc('[data-excerpt] mark')).to_have_text('poisonous')
        shot('term')
        if os.getenv('TINGYE_AXE_PATH'):
            p.add_script_tag(path=os.environ['TINGYE_AXE_PATH'])
            issues=p.evaluate("""async()=>{const r=await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
                return r.violations.map(v=>[v.id,v.nodes.map(n=>[n.target,n.failureSummary.slice(0,185)])]);}""")
            assert not issues,issues
        loc('[data-excerpt] button').first.click()
        p.wait_for_function('()=>window.plays.length>0&&window.sounds.every(a=>a.paused)')
        assert p.evaluate("plays.every(x=>x.muted && x.at>=0.28 && x.at<0.64 && x.src.includes('2020'))"),p.evaluate('plays')
        assert p.evaluate('document.querySelector("#audio").currentTime<0.05')
        loc('[data-excerpt] button').last.click()
        p.wait_for_function('()=>window.plays.length===2')
        assert p.evaluate('plays[1].at<0.38 && plays[1].muted')
        loc('#word-meaning').fill('有毒的（鱼）')
        loc('#word-form [type=submit]').click()
        expect(loc('#word-form')).to_have_count(0)
        assert p.evaluate('sounds.every(a=>a.paused)')
        token.click()
        expect(loc('#word-meaning')).to_have_value('有毒的（鱼）')
        expect(loc('#word-form [type=submit]')).to_be_disabled()
        loc('#word-meaning').fill('有毒的，可能造成伤害')
        p.get_by_role('button',name='更新释义').click()
        expect(loc('#word-form')).to_have_count(0)
        loc('#sentences .sentence').first.locator('[data-word-index="6"]').click()
        expect(loc('[data-glosses]')).to_contain_text('本课释义')
        expect(loc('#word-meaning')).to_have_value('（动物的）刺，蜇伤')
        p.keyboard.press('Escape')
        p.goto(base+'/#vocab')
        expect(loc('#other-view')).to_contain_text('有毒的，可能造成伤害')
        p.get_by_role('button',name='添加生词').first.click()
        term,definition=loc('#edit-vocab [name=term]'),loc('#edit-vocab [name=definition]')
        term.fill('studies')
        expect(definition).to_have_value('n. 研究；学习；v. 学习；研究')
        term.fill('invading')
        definition.fill('我自己写的解释')
        expect(loc('[data-meanings] button').first).to_contain_text('invade')
        expect(definition).to_have_value('我自己写的解释')
        term.fill('notinthedictionaryxyz')
        expect(loc('[data-glosses] small').first).to_contain_text('没有找到')
        expect(definition).to_have_value('我自己写的解释')
        p.keyboard.press('Escape')
        state=p.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1')).words.poisonous")
        assert state['lineId']=='s1' and state['meaning']=='有毒的，可能造成伤害'
        assert len(files)==(2 if width==320 else 1) and not errors and not external
        assert all('poisonous' not in u and 'invading' not in u for u in files)
        print('pass',width,'played',p.evaluate('plays.map(p=>p.at)'),'requests',len(files),'errors',errors)
    except Exception:
        p.screenshot(path=output/f'{width}-failed.png')
        print('errors',errors,'external',external,'words',len(files),'challenge',p.evaluate('plays'))
        raise
    finally:ctx.close()

with sync_playwright() as pw:
    browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio','--disable-background-networking'])
    try:
        for width in widths:check(browser,width)
    finally:browser.close()
