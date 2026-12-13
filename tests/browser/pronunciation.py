"""隔离、静音、本机验证原文查词、生词编辑、复习卡和拼写卡的美式音素。"""
from pathlib import Path
from urllib.parse import urlsplit
import argparse
from playwright.sync_api import sync_playwright, expect


def test_width(browser,base,out,width):
    mobile=width<600
    ctx=browser.new_context(viewport={'width':width,'height':764},locale='zh-CN',
        service_workers='block',has_touch=mobile,is_mobile=mobile,reduced_motion='reduce')
    ctx.add_init_script("""window.audioAttempts=0;
      HTMLMediaElement.prototype.play=function(){this.muted=true;window.audioAttempts++;return Promise.resolve()};""")
    errors,requests,blocked=[],[],[]
    def route(r):
        url=r.request.url
        if r.request.method!='GET' or not url.startswith((base+'/','data:','blob:')):
            blocked.append(urlsplit(url).hostname)
            return r.abort()
        if 'pronunciation-v1.json' in url:
            requests.append(url)
            if width==320 and len(requests)==1:
                return r.fulfill(status=503,body='temporary')
        return r.continue_()
    ctx.route('**/*',route)
    p=ctx.new_page()
    p.set_default_timeout(9900)
    p.on('pageerror',lambda e:errors.append(str(e)))
    loc=p.locator
    def shot(label):
        assert p.evaluate("""()=>{
          const d=document.querySelector('#dialog');
          return document.documentElement.scrollWidth<=innerWidth+1&&d.scrollWidth<=d.clientWidth+1;
        }""")
        p.screenshot(path=out/f'phon-{width}-{label}.png')
    def close():
        p.keyboard.press('Escape')
        expect(loc('#dialog')).not_to_be_visible()
    try:
        p.goto(base+'/#studio',wait_until='networkidle')
        token=loc('#sentences .sentence').first.locator('[data-word-index="1"]')
        expect(token).to_have_text('poisonous')
        assert not requests
        loc('#reading-settings summary').click()
        loc('[data-reading=lookup]').click()
        token.click()
        phon=loc('#word-form [data-phonetics]')
        expect(loc('#word-meaning')).not_to_have_value('')
        if width==320:
            expect(phon).not_to_be_visible()
            # 词典暂时失败时，释义和表单仍可用。切换词条允许重新请求。
            loc('#word-term').fill('studied')
            expect(phon.locator('.phon-ipa')).to_have_text('/stʌdid/')
            loc('#word-term').fill('poisonous')
        expect(phon.locator('.phon-ipa')).to_have_text('/pɔɪzənəs/')
        expect(phon.locator('.phon-stress')).to_have_text('3 音节 · 第 1 音节重读')
        shot('lookup')
        close()
        p.evaluate("location.hash='#vocab'")
        loc('[data-wb=new]').first.click()
        host=loc('#edit-vocab [data-phonetics]')
        term=loc('#edit-vocab [name=term]')
        expect(host).not_to_be_visible()
        term.evaluate("""el=>{
          for(const value of ['read','record','university']){
            el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));
          }
        }""")
        expect(host.locator('.phon-primary')).to_have_text('ɝ')
        expect(host.locator('.phon-secondary')).to_have_text('u')
        expect(host.locator('.phon-stress')).to_have_text('5 音节 · 第 3 音节重读 · 第 1 音节次重读')
        term.fill('not-a-real-test-entry')
        expect(host).not_to_be_visible()
        term.fill('study')
        expect(host.locator('.phon-ipa')).to_have_text('/stʌdi/')
        term.fill('study time')
        expect(host).not_to_be_visible()
        term.fill('interested')
        expect(host.locator('.phon-ipa')).to_have_count(4)
        shot('multi')
        term.fill('record')
        expect(host.locator('.phon-ipa')).to_have_count(3)
        loc('#edit-vocab [name=definition]').fill('记录')
        loc('#edit-vocab [type=submit]').click()
        expect(loc('#dialog')).not_to_be_visible()
        loc('[data-wb=review]').click()
        card=loc('.wb-card [data-phonetics]')
        expect(card.locator('.phon-ipa')).to_have_count(3)
        shot('review')
        close()
        loc('[data-wb=spell]').click()
        expect(card).not_to_be_visible()
        expect(card).to_be_empty()
        loc('.wb-spell input').fill('record')
        loc('.wb-spell input').press('Enter')
        expect(card.locator('.phon-ipa')).to_have_count(3)
        expect(loc('.wb-result')).to_have_text('拼写正确')
        shot('spelling')
        assert len(requests)==(2 if width==320 else 1),requests
        assert not any(any(t in u for t in ('poisonous','record','study','interested')) for u in requests)
        assert not errors and not blocked and p.evaluate('window.audioAttempts')==0,(errors,blocked)
        print(width,'offline lookup, multi, race, card and hidden spelling OK',flush=True)
    except Exception:
        p.screenshot(path=out/f'phon-{width}-failure.png')
        print(errors,requests,blocked,flush=True)
        raise
    finally:
        ctx.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base')
    parser.add_argument('out',type=Path)
    parser.add_argument('widths',type=int,nargs='*')
    args=parser.parse_args()
    base=args.base.rstrip('/')
    url=urlsplit(base)
    assert url.scheme in ('http','https') and url.hostname in ('127.0.0.1','localhost','::1')
    assert not any((url.username,url.password,url.path,url.query,url.fragment))
    args.out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as runtime:
        browser=runtime.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in args.widths or [320,390,820,1366]:
                test_width(browser,base,args.out,width)
        finally:
            browser.close()
