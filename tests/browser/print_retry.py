"""在隔离的回环页提交真实试卷，生成 A4 重练卷，核验文字、卷号和分页。需 Poppler。"""
import re
import subprocess
import unicodedata
from xml.etree import ElementTree as ET

from playwright.sync_api import expect, sync_playwright
from learning import BASE, OUT, WIDTHS, context

ID='cet4-2025-12-2'
PICK=[1,2,3,26,29,36,46,51,55]

def tidy(text):
    return re.sub(r'\s+', '', unicodedata.normalize('NFKC', text))

def pdf_pages(page, stem):
    path=OUT/(stem+'.pdf')
    page.pdf(path=path,format='A4',prefer_css_page_size=True)
    # 默认提取会删除恰在行尾的英语连字符。保留物理行，再排除印刷页码。
    raw=subprocess.check_output(['pdftotext','-layout','-enc','UTF-8',str(path),'-']).decode('utf8')
    pages=[tidy(re.sub(r'\n\s*\d+\s*/\s*\d+\s*$', '', p)) for p in raw.split('\f') if p.strip()]
    assert pages and all(len(x)>40 for x in pages),[len(x) for x in pages]
    bbox=subprocess.check_output(['pdftotext','-bbox',str(path),'-'])
    boxes=list(ET.fromstring(bbox).iterfind('.//{*}page'))
    assert len(boxes)==len(pages)
    for box in boxes:
        width,height=float(box.attrib['width']),float(box.attrib['height'])
        assert 592<width<599 and 838<height<846,(width,height)
        # 除正文外还检查底部页码。页码可落在下页边距，任何字形都不能跨出可打印边界。
        for word in box.iterfind('.//{*}word'):
            left,top,right,bottom=[float(word.attrib[k]) for k in ['xMin','yMin','xMax','yMax']]
            assert 20<=left<=right<=width-20 and 15<=top<=bottom<height-8,(word.text,word.attrib)
    return pages

def capture(page, name):
    assert page.evaluate("""()=>[document.documentElement,...document.querySelectorAll('#retry-print,#retry-print .rp-scroll,.rp-paper')]
      .every(e=>e.scrollWidth<=e.clientWidth+1)""")
    page.screenshot(path=OUT/(name+'.png'))

def check(browser,width):
    ctx,p=context(browser,width)
    errors=[]
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.add_init_script("""window.printCalls=0;
        window.print=()=>{window.printCalls++;dispatchEvent(new Event('beforeprint'));dispatchEvent(new Event('afterprint'));};""")
    prefix=f'print-{width}'
    try:
        p.goto(BASE+'/practice/index.html?paper='+ID)
        p.get_by_role('button',name='交卷并查看结果',exact=True).click()
        p.get_by_role('button',name='确认交卷',exact=True).click()
        expect(p.locator('.paper-score')).to_be_visible()
        p.goto(BASE+'/#mistakes',wait_until='networkidle')
        if width<600:
            p.evaluate("""()=>{document.documentElement.dataset.theme='dark';document.documentElement.dataset.look='warm'}""")
        records="""()=>Object.fromEntries(Object.keys(localStorage).filter(k=>/^tingye\\.(correction|paper)\\./.test(k)).map(k=>[k,localStorage.getItem(k)]))"""
        baseline=p.evaluate(records)
        assert len([k for k in baseline if k.startswith('tingye.correction.')])==55
        opener=p.locator('[data-print-retry]')
        selection=p.locator('#retry-print')
        search=p.locator('[data-review-search]')
        search.fill('第 3 题')
        opener.press('Enter')
        expect(selection.locator('[data-rp-n]')).to_have_count(1)
        expect(selection.locator('[data-rp-n="3"]')).to_be_checked()
        p.keyboard.press('Escape')
        expect(selection).to_have_count(0)
        expect(opener).to_be_focused()
        if width>700:
            opener.click()
            expect(selection).to_be_visible()
            p.mouse.click(4,5)
            expect(selection).to_have_count(0)
        search.fill('')
        expect(p.locator('.book-row')).to_have_count(20)
        opener.click()
        expect(selection.locator('[data-rp-n]')).to_have_count(55)
        selection.locator('[data-rp-clear]').click()
        expect(selection.locator('[data-rp-prepare]')).to_be_disabled()
        for n in PICK:
            selection.locator(f'[data-rp-n="{n}"]').check()
        assert selection.locator('[data-rp-all]').evaluate('e=>e.indeterminate')
        capture(p,prefix+'-choose')
        # 断网提示必须留在选题页，不能打印缺页的卷子。
        p.route('**/api/papers/'+ID,lambda r:r.fulfill(status=503,body='blocked'),times=1)
        selection.locator('[data-rp-prepare]').click()
        expect(selection.locator('[role=alert]')).to_contain_text('未能核对')
        expect(selection.locator('[data-rp-print]')).not_to_be_visible()
        expect(selection.locator('[data-rp-n]:checked')).to_have_count(len(PICK))
        selection.locator('[data-rp-prepare]').click()
        paper=selection.locator('.rp-paper')
        expect(paper).to_be_visible()
        expect(paper.locator('.rp-original')).to_have_attribute('href','/practice/index.html?paper='+ID+'#q1')
        expect(paper.locator('[data-rp-item]')).to_have_count(len(PICK))
        expect(paper.locator('.rp-answers')).to_have_count(0)
        expect(paper.locator('.rp-bank li')).to_have_count(15)
        expect(paper.locator('.rp-match .rp-options')).to_have_count(0)
        assert paper.locator('.rp-group').first.locator('.rp-kind').inner_text().startswith('材料 1')
        assert paper.locator('.rp-group').nth(1).locator('.rp-kind').inner_text().startswith('材料 2')
        capture(p,prefix+'-preview')
        player=paper.locator('[data-rp-audio]').first
        player.click()
        assert paper.locator('audio').evaluate("e=>e.paused&&!e.autoplay&&e.preload==='none'&&e.src.includes('#t=')")
        player.click()
        expect(paper.locator('audio')).to_have_count(0)
        assert p.evaluate('window.printCalls')==0
        plain=pdf_pages(p,prefix+'-practice')
        joined=''.join(plain)
        assert '错题重练卷' in joined and '答案与原句' not in joined and '原声播放器' not in joined
        assert joined.index('材料1')<joined.index('材料2')<joined.index('选词填空')<joined.index('长篇匹配')
        # 全部正文用页面实际渲染的内容作比较。文字提取会合并东亚空格、换行和英文连字。
        for paragraph in paper.locator('.rp-passage p').all_text_contents():
            assert tidy(paragraph) in joined,paragraph[:60]
        expected=ctx.request.get(BASE+'/api/library/'+ID+'-full').json()
        sentences={str(s['id']):s['en'] for s in expected['sentences']}
        checks=[]
        for question in expected['questions'][:3]:
            checks.append(question['prompt'])
            checks.extend(sentences[str(n)] for n in question['evidence'])
        assert all(tidy(text) not in joined for text in checks)
        selection.locator('[data-rp-answers]').check()
        expect(paper.locator('[data-rp-answer]')).to_have_count(len(PICK))
        paper.locator('.rp-answers').evaluate('e=>e.scrollIntoView()')
        capture(p,prefix+'-answers')
        combined=pdf_pages(p,prefix+'-answers')
        assert combined[:len(plain)]==plain
        assert len(combined)>len(plain) and combined[len(plain)].startswith('答案与原句')
        tail=''.join(combined[len(plain):])
        assert all(tidy(text) in tail for text in checks)
        assert all('第'+str(n)+'题' in tail for n in PICK)
        for page in [1,len(plain)+1]:
            subprocess.run(['pdftoppm','-f',str(page),'-l',str(page),'-scale-to','980','-png',
                            str(OUT/(prefix+'-answers.pdf')),str(OUT/prefix)],check=True)
        assert p.evaluate('window.printCalls')==0
        selection.locator('[data-rp-print]').click()
        assert p.evaluate('window.printCalls')==1
        expect(p.locator('#retry-print-output')).to_have_count(0)
        selection.locator('[data-rp-answers]').uncheck()
        expect(selection.locator('.rp-answers')).to_have_count(0)
        selection.locator('[data-rp-back]').click()
        expect(selection.locator('[data-rp-n]:checked')).to_have_count(len(PICK))
        selection.locator('[data-rp-close]').click()
        expect(selection).to_have_count(0)
        assert p.evaluate(records)==baseline
        opener.click()
        expect(selection).to_be_visible()
        p.evaluate("()=>document.dispatchEvent(new Event('tingye:exam-lock'))")
        expect(selection).to_have_count(0)
        assert not errors,errors
        print(width,'PDF',len(plain),'题面页 +',len(combined)-len(plain),'答案页，原文、分页、边界、关闭与草稿核对通过')
    except Exception:
        p.screenshot(path=OUT/(prefix+'-failure.png'))
        print(errors)
        raise
    finally:
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        for width in WIDTHS:
            check(browser,width)
        browser.close()

