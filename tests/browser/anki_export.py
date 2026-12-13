"""用独立静音浏览器实际下载 Anki 和 CSV。仅允许本机测试源，不读取原浏览器。"""
import argparse
import csv
import hashlib
import html
import io
import json
from pathlib import Path
import sqlite3
from urllib.parse import urlsplit
import zipfile

from playwright.sync_api import expect, sync_playwright

SOURCE = '第一篇 · 引号 " 与 <标题>'
SPECIAL = '中文 <img src=x> & "释义" [sound:x] [latex] {{Front}}'


def validate_package(content, expected):
    with zipfile.ZipFile(io.BytesIO(content)) as archive:
        assert sorted(archive.namelist()) == ['collection.anki2', 'media']
        assert archive.read('media') == b'{}'
        data = archive.read('collection.anki2')
    # 直接查兼容包数据库，检查字段、排程、注入字符与导出范围。
    assert b'never-export' not in data
    db = sqlite3.connect(':memory:')
    try:
        db.deserialize(data)
        assert db.execute('PRAGMA integrity_check').fetchone() == ('ok',)
        count = db.execute('SELECT count(*) FROM cards WHERE type=0 AND queue=0 AND reps=0').fetchone()[0]
        assert count == expected
        assert db.execute('SELECT count(*) FROM revlog').fetchone() == (0,)
        info = db.execute('SELECT ver,models,decks FROM col').fetchone()
        assert info[0] == 11
        model = next(iter(json.loads(info[1]).values()))
        assert [f['name'] for f in model['flds']] == ['Word','Meaning','Source']
        assert [x['name'] for x in json.loads(info[2]).values() if x['id'] != 1] == ['听页 · 生词']
        notes = {}
        guids = {}
        for guid,fields,checksum in db.execute('SELECT guid,flds,csum FROM notes'):
            assert not any(fragment in fields for fragment in ('<img', '[sound:', '[latex]', '{{Front}}'))
            term,meaning,source = map(html.unescape,fields.split('\x1f'))
            assert checksum == int(hashlib.sha1(term.encode()).hexdigest()[:8],16)
            notes[term] = (meaning,source)
            guids[term] = guid
        assert len(notes) == len(set(guids.values())) == expected
        assert notes['#include'] == (SPECIAL,SOURCE)
        if expected > 1:
            assert notes['commuter'] == ('通勤者','')
        return guids
    finally:
        db.close()


def validate_text(content,expected):
    text = content.decode('utf-8')
    assert text.startswith('#separator:Tab\n#html:true\n')
    assert all(x not in text for x in ('#columns:', 'never-export', '<img', '[sound:', '[latex]', '{{Front}}'))
    records = list(csv.reader(io.StringIO(text),delimiter='\t'))
    notes = {a:b for a,b in (row for row in records if len(row)==2)}
    assert len(notes)==expected
    assert html.unescape(notes['#include']) == SPECIAL+'<br><br><small>'+SOURCE+'</small>'


def check(browser,base,out,width):
    mobile = width < 600
    ctx = browser.new_context(viewport={'width':width, 'height':760}, accept_downloads=True,
                              is_mobile=mobile, has_touch=mobile, locale='zh-CN',
                              service_workers='block', reduced_motion='reduce')
    # 拦截所有外联和非 GET，验证词条、释义和笔记不会随请求发送。
    blocked,workers,errors,downloads = [],[],[],[]
    reject_worker = False
    def local(route):
        url=route.request.url
        if route.request.method != 'GET' or not url.startswith((base+'/', 'blob:', 'data:')):
            blocked.append(urlsplit(url).hostname)
            return route.abort()
        if '/vendor/anki-worker.mjs' in url:
            workers.append(url)
            if reject_worker:
                return route.abort()
        return route.continue_()
    ctx.route('**/*',local)
    ctx.add_init_script("HTMLMediaElement.prototype.play=function(){this.muted=true;return Promise.resolve()}")
    page=ctx.new_page()
    page.on('pageerror',lambda error:errors.append(str(error)))
    page.on('download',lambda file:downloads.append(file.suggested_filename))
    page.set_default_timeout(12000)
    def download(selector,suffix):
        with page.expect_download(timeout=30000) as capture:
            page.locator(selector).click()
        d=capture.value
        assert d.suggested_filename.endswith(suffix)
        return d.path().read_bytes()
    def shot(name):
        size=page.evaluate('[innerWidth,document.documentElement.scrollWidth]')
        assert size[1]<=size[0]+1,(name,size)
        page.screenshot(path=out/f'anki-{width}-{name}.png')
    def close():
        page.keyboard.press('Escape')
        expect(page.locator('#dialog')).not_to_be_visible()
    try:
        page.goto(base+'/#vocab',wait_until='networkidle')
        expect(page.locator('[data-wb=anki]')).not_to_be_visible()
        page.locator('[data-wb=new]').first.click()
        page.fill('#edit-vocab [name=term]','commuter')
        page.fill('#edit-vocab [name=definition]','通勤者')
        page.click('#edit-vocab [type=submit]')
        expect(page.locator('.vocab-row')).to_have_count(1)
        # 模拟历史收藏、本课出处和一条未补全的释义，不更改任何实际用户数据。
        page.evaluate("""([meaning,lessonTitle])=>{
          const key='tingye.study.v1',study=JSON.parse(localStorage.getItem(key));
          study.words['#include']={term:'#include',meaning,lessonTitle,lessonId:'never-export',lineId:'never-export',at:1};
          study.words.hollow={term:'hollow',meaning:'',at:2};
          localStorage.setItem(key,JSON.stringify(study));
          sessionStorage.setItem('demo','never-export');
        }""",[SPECIAL,SOURCE])
        page.reload(wait_until='networkidle')
        expect(page.locator('.vocab-row')).to_have_count(3)
        before=page.evaluate("localStorage.getItem('tingye.study.v1')")
        assert '通勤者' in download('[data-act=export-words]','.csv').decode('utf-8-sig')
        shot('toolbar')
        page.click('[data-wb=anki]')
        expect(page.locator('#dialog-body')).to_contain_text('2 张卡片')
        expect(page.locator('#dialog-body')).to_contain_text('已跳过 1')
        shot('dialog')
        text=download('[data-anki=txt]','.txt')
        validate_text(text,2)
        assert not workers
        # 失败可取消、可重试，且不会因此强制下载 TXT。
        reject_worker=True
        page.click('[data-anki=apkg]')
        expect(page.locator('#dialog [role=status]')).to_contain_text('重试')
        assert len(downloads)==2
        assert download('[data-anki=txt]','.txt')==text
        reject_worker=False
        package=download('[data-anki=apkg]','.apkg')
        guids=validate_package(package,2)
        assert download('[data-anki=apkg]','.apkg')==package
        assert len(workers)==2
        close()
        page.fill('[data-word-search]','no-match')
        expect(page.locator('[data-wb=anki]')).to_be_disabled()
        page.fill('[data-word-search]','#include')
        page.click('[data-wb=anki]')
        expect(page.locator('#dialog-body')).to_contain_text('当前筛选结果 · 1 张')
        filtered=download('[data-anki=apkg]','.apkg')
        assert validate_package(filtered,1)['#include']==guids['#include']
        validate_text(download('[data-anki=txt]','.txt'),1)
        close()
        page.click('[data-wb=anki]')
        previous=len(downloads)
        page.evaluate("""()=>{
          document.querySelector('[data-anki=apkg]').click();
          document.querySelector('#dialog').close();
        }""")
        page.wait_for_timeout(350)
        assert len(downloads)==previous
        assert before==page.evaluate("localStorage.getItem('tingye.study.v1')")
        assert not blocked and not errors,(blocked,errors)
        (out/f'cards-{width}.apkg').write_bytes(package)
        (out/f'cards-{width}.txt').write_bytes(text)
        (out/f'filtered-{width}.apkg').write_bytes(filtered)
        print(width,'CSV + TXT + APKG, failure, retry, filters, cancellation, local only OK',flush=True)
    finally:
        ctx.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base')
    parser.add_argument('out',type=Path)
    parser.add_argument('widths',nargs='*',type=int)
    args=parser.parse_args()
    origin=args.base.rstrip('/')
    url=urlsplit(origin)
    assert url.scheme in ('http','https') and url.hostname in ('127.0.0.1','::1','localhost')
    assert not url.path and not url.query and not url.fragment and not url.username and not url.password
    args.out.mkdir(parents=True,exist_ok=True)
    with sync_playwright() as runtime:
        browser=runtime.chromium.launch(channel='msedge',headless=True,args=['--mute-audio'])
        try:
            for width in args.widths or [320,390,820,1366]:
                check(browser,origin,args.out,width)
        finally:
            browser.close()
