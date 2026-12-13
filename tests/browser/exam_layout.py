"""本机无头 Edge。验证听力模考与整卷的答题卡位置、滚动、旋转、跳题及实际交卷。"""
import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright


# 两道静音保护。系统不出声，每个网页播放器在 play 前还要检查 muted。
SILENT = """window.checkedAudio=[];
const OriginalAudio=window.Audio,play=HTMLMediaElement.prototype.play;
window.Audio=function(...args){const a=new OriginalAudio(...args);a.defaultMuted=true;a.muted=true;checkedAudio.push(a);return a};
HTMLMediaElement.prototype.play=function(...args){
    this.muted=true;
    if(!this.muted)throw Error('无法静音');
    return play.apply(this,args);
};"""


def check(browser, base, out, width, height, scale):
    size = {'width': width, 'height': height}
    tag = f'{width}x{height}-{scale}'
    # 683×425 @2x 对应 1366×850 窗口按 200% 重排后的 CSS 像素，另测触摸横屏。
    ctx = browser.new_context(viewport=size, locale='zh-CN', device_scale_factor=scale,
                              is_mobile=scale == 1 and width < 1000, has_touch=width < 1000,
                              service_workers='block', reduced_motion='reduce')
    ctx.route('**/*', lambda r:r.continue_() if r.request.method=='GET' and
              r.request.url.startswith((base+'/', 'data:', 'blob:')) and '/api/explain' not in r.request.url
              else r.abort())
    ctx.add_init_script(SILENT)
    p = ctx.new_page()
    p.set_default_timeout(8500)
    errors = []
    p.on('pageerror', lambda e:errors.append(str(e)))
    measurements = {}

    def shot(name):
        assert p.evaluate("document.documentElement.scrollWidth <= innerWidth+1"), (tag, name)
        p.screenshot(path=out/f'{tag}-{name}.png')

    def button(name):
        return p.locator(f'[data-exam-action="{name}"]')

    def hit(selector):
        # 不能只看 visible。用命中测试检出“元素尺寸正常，实际却被另一层挡住”。
        ok = p.locator(selector).evaluate("""el=>{
            const r=el.getBoundingClientRect();
            const target=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
            return r.width>0&&r.height>0&&el.contains(target);
        }""")
        assert ok, (tag, selector)

    def show_card():
        if width <= 760:
            button('open-card').click()
            expect(p.locator('#exam-mobile-sheet')).to_be_visible()
            expect(button('open-card')).to_have_attribute('aria-expanded','true')
        else:
            expect(p.locator('.exam-aside-slot')).to_be_visible()
        expect(button('jump')).to_have_count(25)
        dims = button('jump').first.bounding_box()
        assert dims['height'] >= 44 and dims['width'] >= 43.9, dims

    try:
        p.goto(base+'/#exam',wait_until='networkidle')
        p.locator('[data-exam-pick]').select_option('cet4-2021-12-1-full')
        button('start').click()
        p.wait_for_function('()=>checkedAudio.some(a=>a.muted&&!a.paused&&a.currentTime>.06)')
        expect(p.locator('#exam-q-0')).to_be_enabled()
        expect(p.locator('.mast')).not_to_be_visible()
        shot('active')
        if width <= 760:
            assert button('open-card').evaluate("b=>!!b.closest('.exam-live-banner')&&getComputedStyle(b).position!=='fixed'")
            hit('[data-exam-action=open-card]')
            assert button('open-card').bounding_box()['height'] >= 44
        p.locator('#exam-q-0 label').nth(2).click()
        button('flag').first.click()
        show_card()
        expect(button('jump').first).to_have_attribute('aria-label','第 1 题，已答，标记待查')
        shot('sheet')
        if width == 390:
            p.set_viewport_size({'width':844,'height':390})
            expect(p.locator('#exam-mobile-sheet')).not_to_be_visible()
            expect(p.locator('.exam-aside-slot .exam-answer-card')).to_be_visible()
            expect(button('open-card')).to_have_attribute('aria-expanded','false')
            p.set_viewport_size(size)
            expect(button('open-card')).to_be_visible()
            show_card()
        button('jump').nth(12).click()
        expect(p.locator('#exam-q-12')).to_be_focused()
        hit('#exam-q-12 legend')
        hit('#exam-q-12 label:first-child')
        if width <= 760:
            banner = p.locator('.exam-live-banner').bounding_box()
            assert p.locator('#exam-q-12 legend').bounding_box()['y'] >= banner['y']+banner['height']
            hit('[data-exam-action=open-card]')
        else:
            hit('[data-exam-card-clock]')
            if height < 500:
                # 右边卡片在矮屏能独立滚动，不带走左侧当前题。
                y = p.evaluate('scrollY')
                p.locator('.exam-answer-card').focus()
                p.keyboard.press('End')
                p.wait_for_function("()=>document.querySelector('.exam-answer-card').scrollTop>0")
                assert abs(y-p.evaluate('scrollY')) <= 1
                hit('[data-exam-card-clock]')
        shot('jump')
        measurements['examQuestionTop'] = p.locator('#exam-q-12 legend').bounding_box()['y']
        p.locator('#exam-q-12 label').nth(1).click()
        show_card()
        button('submit').click()
        expect(p.locator('[data-exam-confirm-copy]')).to_contain_text('23 题未作答')
        p.keyboard.press('Escape')
        expect(p.locator('.exam-dialog')).not_to_be_visible()
        button('submit').click()
        button('confirm').click()
        expect(p.locator('[data-exam-phase=done]')).to_be_visible()
        assert p.evaluate("checkedAudio.every(a=>a.paused)")
        exam = p.evaluate("JSON.parse(localStorage.getItem('tingye.exam.v1'))")
        assert exam['status']=='done' and exam['flags'][0] and exam['choices'][0]==2 and exam['choices'][12]==1
        shot('result')

        p.goto(base+'/#papers',wait_until='networkidle')
        p.locator('.archive-search input').fill('2021年12月 CET-4 第一套')
        p.locator('.volume-link').click()
        p.locator('#q1 button[aria-pressed]').nth(2).click()
        if p.locator('.paper-sheet-trigger').is_visible():
            hit('.paper-sheet-trigger')
            p.locator('.paper-sheet-trigger').click()
        nav = p.locator('.answer-sheet a[href="#q13"]:visible')
        nav.click()
        expect(p.locator('.paper-drawer')).not_to_be_visible()
        expect(p.locator('#q13')).to_be_in_viewport()
        hit('#q13 button[aria-pressed]:first-child')
        measurements['paperQuestionTop'] = p.locator('#q13').bounding_box()['y']
        p.locator('#q13 button[aria-pressed]').nth(1).click()
        shot('paper-jump')
        if p.locator('.paper-sheet-trigger').is_visible():
            p.locator('.paper-sheet-trigger').click()
        p.locator('.answer-sheet:visible').get_by_role('button', name='交卷', exact=True).click()
        p.get_by_role('button', name='确认交卷', exact=True).click()
        expect(p.locator('#report')).to_be_visible()
        attempt = p.evaluate("JSON.parse(localStorage.getItem('tingye.paper.cet4-2021-12-1.attempt'))")
        assert attempt['result']['blank']==53
        assert not errors, errors
        print(tag, '模考+整卷跳题、交卷通过',measurements,flush=True)
        return measurements
    except Exception:
        p.screenshot(path=out/f'{tag}-failure.png')
        print('失败', tag, errors, flush=True)
        raise
    finally:
        ctx.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base')
    parser.add_argument('out',type=Path)
    parser.add_argument('widths',type=int,nargs='*')
    args = parser.parse_args()
    base = args.base.rstrip('/')
    url = urlsplit(base)
    if url.scheme!='http' or url.hostname not in ('127.0.0.1','localhost','::1') or url.username or url.path or url.query or url.fragment:
        parser.error('只允许使用本地回环 HTTP 地址')
    args.out.mkdir(exist_ok=True,parents=True)
    with sync_playwright() as sp:
        browser = sp.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            sizes = [(320,840,1),(390,840,1),(820,910,1),(1366,850,1),(844,390,1),(658,320,1),(683,425,2)]
            data = {w:check(browser,base,args.out,w,h,s) for w,h,s in sizes if not args.widths or w in args.widths}
            (args.out/'positions.json').write_text(json.dumps(data,indent=2),encoding='utf8')
        finally:
            browser.close()
