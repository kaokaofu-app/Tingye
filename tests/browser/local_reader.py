"""用自制的两页英文 PDF、纯文本和粘贴样本验证精读。仅允许本地无声测试。"""
import argparse
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright,expect


def pdf_sample(lines):
    # 标准字体和文本流，按实际字节偏移写 xref。不接触任何用户文件。
    objects=[
        b'<< /Type /Catalog /Pages 2 0 R >>',
        ('<< /Type /Pages /Count '+str(len(lines))+' /Kids ['+
         ' '.join(f'{4+i*2} 0 R' for i in range(len(lines)))+'] >>').encode(),
        b'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    ]
    for line in lines:
        data=('BT /F1 14 Tf 40 720 Td ('+line+') Tj ET\n').encode()
        objects.append(('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 610 760] /Resources '
                        '<< /Font << /F1 3 0 R >> >> /Contents '+str(len(objects)+2)+' 0 R >>').encode())
        objects.append(b'<< /Length '+str(len(data)).encode()+b' >>\nstream\n'+data+b'endstream')
    output=bytearray(b'%PDF-1.4\n')
    xref=['0000000000 65535 f ']
    for i,item in enumerate(objects,1):
        xref.append(f'{len(output):010d} 00000 n ')
        output.extend(str(i).encode()+b' 0 obj\n'+item+b'\nendobj\n')
    offset=len(output)
    output.extend((f'xref\n0 {len(xref)}\n'+'\n'.join(xref)+
        f'\ntrailer\n<< /Size {len(xref)} /Root 1 0 R >>\nstartxref\n{offset}\n%%EOF\n').encode())
    return bytes(output)


def run(browser,base,out,width):
    ctx=browser.new_context(viewport={'width':width,'height':790},has_touch=width<600,
        is_mobile=width<600,service_workers='block',reduced_motion='reduce',locale='zh-CN')
    blocked,errors,remote=[],[],[]
    def route(r):
        url=r.request.url
        if (r.request.method!='GET' or not url.startswith((base+'/','data:','blob:')) or
            'private-canary' in url or 'reader-exfil' in url):
            blocked.append(urlsplit(url).path)
            return r.abort()
        if 'vendor/pdfjs' in url:
            remote.append(url)
        return r.continue_()
    ctx.route('**/*',route)
    ctx.add_init_script("""HTMLMediaElement.prototype.play=function(){this.muted=true;return Promise.resolve()}""")
    page=ctx.new_page()
    page.set_default_timeout(8000)
    page.on('pageerror',lambda e:errors.append(str(e)))
    loc=page.locator
    btn=lambda name:loc('[data-lr='+name+']')
    article=loc('.lr-article')
    def upload(file,data):
        loc('.local-reader [type=file]').set_input_files({'name':file,'mimeType':'application/octet-stream','buffer':data})
    def shot(name):
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth+1")
        page.screenshot(path=out/f'reader-{width}-{name}.png')
    try:
        page.goto(base+'/#reader',wait_until='networkidle')
        expect(loc('.local-reader h1')).to_have_text('本地精读')
        shot('start')
        paste=loc('.lr-input textarea')
        paste.fill('A short article about study habits. This is a private-canary.\n\n'
                   'The second paragraph has a literal <img src="/reader-exfil"> and another study example.')
        btn('paste').click()
        expect(article.locator('p')).to_have_count(2)
        assert not article.locator('img,a,script').count()
        assert not remote
        btn('focus').click()
        expect(article.locator('p')).to_have_count(1)
        btn('nextPart').click()
        expect(article).to_contain_text('The second paragraph')
        btn('focus').click()
        btn('settings').click()
        loc('.lr-settings [data-size]').select_option('22')
        loc('.lr-settings [data-height]').select_option('2.2')
        assert article.evaluate("e=>getComputedStyle(e).fontSize")=='22px'
        btn('settings').click()
        btn('find').click()
        query=loc('.lr-search input')
        query.fill('study')
        query.press('Enter')
        expect(article.locator('mark.lr-match')).to_have_count(1)
        expect(article.locator('mark')).to_have_count(2)
        query.press('Enter')
        expect(loc('.lr-result')).to_contain_text('2 / 2')
        article.locator('mark.lr-match').click()
        expect(loc('#word-term')).to_have_value('study')
        assert 'private-canary' not in loc('#dialog').inner_text()
        loc('#word-meaning').fill('学习')
        loc('#word-form [type=submit]').click()
        expect(loc('#dialog')).not_to_be_visible()
        expect(article.locator('p')).to_have_count(2)
        assert page.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1')).words.study.meaning")=='学习'
        assert not page.evaluate("JSON.stringify([localStorage,sessionStorage]).includes('private-canary')")
        shot('text')
        btn('clear').click()
        expect(paste).to_have_value('')
        upload('reading.md',b'## This is Markdown.\n[Local link](/reader-exfil)')
        expect(article).to_contain_text('Markdown')
        assert not article.locator('a').count()
        btn('clear').click()
        upload('empty.pdf',pdf_sample(['']))
        expect(loc('.lr-alert')).to_contain_text('文字')
        upload('practice.pdf',pdf_sample(['This page contains a private-canary exercise.',
              'Reading a sentence aloud can help you remember the rhythm.']))
        expect(article).to_contain_text('private-canary')
        btn('find').click()
        query.fill('rhythm')
        btn('after').click()
        expect(article.locator('mark.lr-match')).to_have_text('rhythm')
        expect(loc('.lr-paging select')).to_have_value('1')
        shot('pdf')
        article.locator('mark.lr-match').click()
        expect(loc('#word-term')).to_have_value('rhythm')
        page.keyboard.press('Escape')
        btn('prev').click()
        expect(article).to_contain_text('private-canary')
        btn('next').click()
        expect(article).to_contain_text('Reading a sentence')
        btn('back').click()
        expect(loc('.local-reader')).to_have_count(0)
        page.go_back()
        expect(loc('.local-reader textarea')).to_have_value('')
        assert not page.evaluate("JSON.stringify([localStorage,sessionStorage]).includes('private-canary')")
        assert remote and not errors and not blocked,(remote,errors,blocked)
        print(width,'local PDF, paste, Markdown, cross-page search, lookup, clear OK',flush=True)
    except Exception:
        print('errors',errors,'blocked',blocked,'notice',loc('.lr-alert').all_text_contents(),flush=True)
        page.screenshot(path=out/f'reader-{width}-failure.png')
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
            for width in args.widths or [390,1366]:
                run(browser,base,args.out,width)
        finally:
            browser.close()
