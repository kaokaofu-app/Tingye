"""本机静音 Edge 验收。使用独立档案、合成密码和临时下载，禁止外联或调用模型。"""
import json
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import expect, sync_playwright
from learning import BASE, OUT, WIDTHS, context

STUDY = 'tingye.study.v1'
LESSON = 'cet4-2020-12-1-full'
NOTE = 'synthetic-local-note-汉字'
SECRET = 'Only-in-tests-🔒-2026'
FORM = '[data-backup-password]'
ALERT = FORM + ' [role=alert]'
STATUS = '[data-backup-state]'
ENCRYPT = '[data-backup=encrypt]'
SAVE = '[data-backup=save]'
CONFIRM = '[data-apply-study]'
AXE = Path(__file__).resolve().parents[2] / 'deploy/learning-tools/node_modules/axe-core/axe.min.js'


def profile(browser, width, seed=None):
    ctx, page = context(browser, width)
    issues, downloads = [], []

    def limit(route):
        req = route.request
        if req.url.startswith(('blob:', 'data:')):
            return route.continue_()
        if (req.method not in ('GET', 'HEAD') or not req.url.startswith(BASE + '/')
                or '/api/explain' in req.url or 'Only-in-tests' in req.url or 'synthetic-local' in req.url):
            issues.append('unexpected network request')
            return route.abort()
        route.continue_()

    ctx.route('**/*', limit)
    page.on('pageerror', lambda e: issues.append(type(e).__name__))
    page.on('download', lambda file: downloads.append(file.suggested_filename))
    page.add_init_script("""const save = Storage.prototype.setItem;
      window.wroteSecret=false;
      Storage.prototype.setItem=function(k,v) {
        if (String(k).includes('Only-in-tests')||String(v).includes('Only-in-tests'))window.wroteSecret=true;
        return save.call(this,k,v);
      };""")
    if seed:
        page.add_init_script("""if(!localStorage.getItem('%s'))localStorage.setItem('%s',%s);""" %
                             (STUDY, STUDY, json.dumps(json.dumps(seed))))
    page.goto(BASE + '/#progress', wait_until='networkidle')
    page.locator(ENCRYPT).wait_for()
    return ctx, page, issues, downloads


def check_storage(page, issues):
    assert not issues, issues
    assert page.evaluate("""()=>!window.wroteSecret &&
      ![JSON.stringify(localStorage),JSON.stringify(sessionStorage),document.cookie,
        document.body.innerText,location.href].some(x=>x.includes('Only-in-tests'))""")
    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth+1')


def snapshot(page, width, step):
    page.wait_for_timeout(80)
    dialog = page.locator('#dialog')
    assert dialog.evaluate('e=>e.scrollWidth<=e.clientWidth+1')
    page.screenshot(path=OUT/f'backup-{width}-{step}.png', mask=[page.locator('input[type=password]')])
    if AXE.is_file():
        if not page.evaluate('!!window.axe'):
            page.evaluate(AXE.read_text(encoding='utf8'))
        issues = dialog.evaluate("""async e=>(await axe.run(e,{runOnly:{type:'tag',
          values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}))
          .violations.map(v=>[v.id,v.nodes.map(n=>n.target)])""")
        assert not issues, issues


def selected(page, raw, name='study.tybak'):
    page.locator('[data-file]').set_input_files(dict(name=name, mimeType='application/octet-stream', buffer=raw))


def enter(page, word, repeat=None):
    first = page.locator('[name=backup-password]')
    first.fill(word)
    if repeat is not None:
        first = page.locator('[name=backup-repeat]')
        first.fill(repeat)
    first.press('Enter')


def state(page):
    return page.evaluate('k=>JSON.parse(localStorage.getItem(k))||{}', STUDY)


def interrupt(page):
    # 可控地让派生过程跨越关闭弹窗的时刻，避免在不同性能的机器上靠固定等待碰运气。
    page.evaluate("""()=>{
      const derive=SubtleCrypto.prototype.deriveKey;
      window.releaseKey=null;
      SubtleCrypto.prototype.deriveKey=async function(...args){
        SubtleCrypto.prototype.deriveKey=derive;
        await new Promise(resolve=>window.releaseKey=resolve);
        return derive.apply(this,args);
      };
    }""")
    enter(page, SECRET, SECRET if page.locator('[name=backup-repeat]').count() else None)
    page.wait_for_function('!!window.releaseKey')
    assert page.locator(FORM+' input').evaluate_all('els=>els.every(e=>e.disabled&&!e.value)')
    page.keyboard.press('Escape')
    page.evaluate('window.releaseKey()')
    expect(page.locator(ENCRYPT)).to_be_enabled()
    expect(page.locator('#dialog')).not_to_be_visible()


def source(browser, width):
    record = dict(prefs=dict(lastUnit=dict(id=LESSON, **{'from': 3})), lastLesson=LESSON,
                  lessons={LESSON: dict(position=160, index=2, notes=dict(s1=NOTE))},
                  words={'trial': dict(term='trial', meaning='试验')})
    ctx, page, issues, downloads = profile(browser, width, record)
    try:
        page.locator(ENCRYPT).click()
        expect(page.locator('[autocomplete=new-password]')).to_have_count(2)
        expect(page.locator(FORM)).to_contain_text('忘记后无法找回')
        snapshot(page, width, 'encrypt')
        enter(page, SECRET, 'typo')
        expect(page.locator(ALERT)).to_contain_text('不一致')
        enter(page, 'short', 'short')
        expect(page.locator(ALERT)).to_contain_text('至少 12')
        interrupt(page)
        assert not downloads
        page.locator(ENCRYPT).click()
        with page.expect_download() as event:
            enter(page, SECRET, SECRET)
        assert event.value.suggested_filename.endswith('.tybak')
        encrypted = event.value.path().read_bytes()
        assert encrypted.startswith(b'TYBK-GCM') and SECRET.encode() not in encrypted and NOTE.encode() not in encrypted
        expect(page.locator(STATUS)).to_contain_text('已生成加密备份')
        assert len(downloads) == 1
        with page.expect_download() as event:
            page.locator(SAVE).click()
        plain = event.value.path().read_bytes()
        assert event.value.suggested_filename.endswith('.json')
        data = json.loads(plain)['data']
        assert data['lessons'][LESSON]['notes']['s1'] == NOTE
        assert data['lastUnit'] == record['prefs']['lastUnit']
        assert SECRET.encode() not in plain
        check_storage(page, issues)
        return encrypted, plain
    finally:
        ctx.close()


def target(browser, width, encrypted, plain):
    ctx, page, issues, downloads = profile(browser, width)
    try:
        selected(page, encrypted[:-1])
        expect(page.locator(STATUS)).to_contain_text('格式有误')
        assert not page.locator(FORM).count()
        modified = bytearray(encrypted)
        modified[-1] ^= 1
        selected(page, bytes(modified))
        enter(page, SECRET)
        expect(page.locator(ALERT)).to_contain_text('文件已损坏')
        page.keyboard.press('Escape')
        selected(page, encrypted, 'renamed.json')
        expect(page.locator('[autocomplete=current-password]')).to_have_count(1)
        snapshot(page, width, 'unlock')
        enter(page, 'wrong')
        expect(page.locator(ALERT)).to_contain_text('密码不正确')
        interrupt(page)
        assert LESSON not in state(page).get('lessons', {})
        selected(page, encrypted)
        enter(page, SECRET)
        expect(page.locator(CONFIRM)).to_be_visible()
        expect(page.locator('.backup-preview')).to_contain_text('明文')
        snapshot(page, width, 'preview')
        page.keyboard.press('Escape')
        assert LESSON not in state(page).get('lessons', {})
        selected(page, encrypted)
        enter(page, SECRET)
        page.locator(CONFIRM).wait_for()
        # 预览以后另一标签页保存新草稿。原预览必须作废，重新核对时也不能复用先前的密码。
        page.evaluate("localStorage.setItem('tingye.paper.cet4-2025-12-1.attempt','{}')")
        page.locator(CONFIRM).click()
        expect(page.locator(CONFIRM)).to_have_text('重新核对')
        assert LESSON not in state(page).get('lessons', {})
        page.locator(CONFIRM).click()
        expect(page.locator('[name=backup-password]')).to_have_value('')
        enter(page, SECRET)
        page.locator(CONFIRM).click()
        expect(page.locator('#dialog')).not_to_be_visible()
        page.reload(wait_until='networkidle')
        restored = state(page)
        assert restored['lessons'][LESSON]['notes']['s1'] == NOTE
        assert restored['prefs']['lastUnit'] == {'id': LESSON, 'from': 3}
        assert restored['words']['trial']['meaning'] == '试验'
        selected(page, plain, 'study.json')
        expect(page.locator('#dialog-title')).to_have_text('核对学习备份')
        assert not page.locator(CONFIRM).count() and not page.locator(FORM).count()
        page.keyboard.press('Escape')
        # 仅在这个临时标签页内模拟非 HTTPS 环境，验证两条加密路径均阻断。
        page.evaluate("Object.defineProperty(window,'isSecureContext',{value:false,configurable:true})")
        page.locator(ENCRYPT).click()
        expect(page.locator(STATUS)).to_contain_text('HTTPS')
        page.locator(STATUS).evaluate("e=>e.textContent=''")
        selected(page, encrypted)
        expect(page.locator(STATUS)).to_contain_text('HTTPS')
        assert not downloads and not page.locator(FORM).count()
        check_storage(page, issues)
    finally:
        ctx.close()


def quota(browser, width):
    old = {'words': {'draft': {'term': 'draft', 'meaning': '草稿'}}}
    ctx, page, issues, downloads = profile(browser, width, old)
    try:
        block = "Storage.prototype.setItem=function(){throw new DOMException('quota','QuotaExceededError')}"
        page.evaluate('()=>{'+block+'}')
        page.add_init_script(block)
        page.reload(wait_until='networkidle')
        page.locator(ENCRYPT).click()
        enter(page, SECRET, SECRET)
        saved = page.locator('[data-saved-only]')
        expect(saved).to_contain_text('加密导出')
        assert not downloads
        with page.expect_download() as event:
            saved.click()
        assert event.value.path().read_bytes().startswith(b'TYBK-GCM') and state(page) == old
        check_storage(page, issues)
    finally:
        ctx.close()


if __name__ == '__main__':
    if urlsplit(BASE).hostname not in ('127.0.0.1', 'localhost', '::1'):
        raise ValueError('只测试本机实例')
    with sync_playwright() as runtime:
        browser = runtime.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            for width in WIDTHS:
                target(browser, width, *source(browser, width))
                print(width, 'encrypted + JSON, cancel, stale preview, fields, isolation OK', flush=True)
            quota(browser, WIDTHS[0])
            print('encrypted saved-only confirmation OK, axe:', AXE.is_file(), flush=True)
        finally:
            browser.close()
