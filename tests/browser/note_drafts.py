"""本机无头 Edge 演练精听笔记，不使用现有用户资料、外部网络、模型或声音。"""
import argparse
import json
from pathlib import Path
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright, expect


PREFIX = "tingye.note-draft.v1."


def drafts(page):
    return page.evaluate("""prefix => Object.entries(sessionStorage).filter(([k])=>k.startsWith(prefix))
        .map(([key,item])=>[key,JSON.parse(item)])""", PREFIX)


def saved(page):
    return page.evaluate("""()=>Object.values(JSON.parse(localStorage.getItem('tingye.study.v1')||'{}').lessons||{})
        .flatMap(l=>Object.values(l.notes||{}))""")


def protected_by_warning(page):
    return page.evaluate("""()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true}))""")


def note(page):
    if not page.locator('[data-act=notes]').is_visible():
        page.locator('#study-tools summary').click()
    page.locator('[data-act=notes]').click()
    expect(page.locator('#line-note')).to_be_visible()
    return page.locator('#line-note')


def close(page):
    page.locator('#dialog [data-act=close-dialog]').click()
    expect(page.locator('#dialog')).not_to_be_visible()


def save(page):
    page.locator('#note-form [type=submit]').click()
    expect(page.locator('#dialog')).not_to_be_visible()
    assert not protected_by_warning(page)


def seek(page, seconds):
    # 拖动暂停中的进度条，不触发逐句播放。
    page.locator('#seek').evaluate("""(el,time)=>{el.value=time;el.dispatchEvent(new Event('input',{bubbles:true}));
        el.dispatchEvent(new Event('change',{bubbles:true}));}""", seconds)


def check(browser, base, out, width):
    ctx = browser.new_context(viewport=dict(width=width, height=830), locale='zh-CN', service_workers='block',
                              is_mobile=width < 700, has_touch=width < 700, reduced_motion='reduce')
    ctx.route('**/*', lambda r: r.continue_() if r.request.url.startswith((base+'/', 'blob:', 'data:'))
              and r.request.method == 'GET' else r.abort())
    ctx.add_init_script("""HTMLMediaElement.prototype.play=function(){
      this.muted=true;return Promise.reject(new DOMException('静音验收','AbortError'))};""")
    errors = []

    def studio():
        p = ctx.new_page()
        p.set_default_timeout(8500)
        p.on('pageerror', lambda err: errors.append(str(err)))
        p.goto(base+'/#studio', wait_until='networkidle')
        expect(p.locator('#studio .q-prompt')).to_be_attached()
        return p

    def shot(page, name):
        assert page.evaluate("""()=>[document.documentElement,document.querySelector('#dialog')].every(el=>
            el.scrollWidth<=el.clientWidth+1)"""), name
        page.screenshot(path=out/f'notes-{width}-{name}.png')

    try:
        page = studio()
        original = '还要分清介词和连读 <b>in</b>'
        note(page).fill(original)
        key, row = drafts(page)[0]
        assert row == {"prior": "", "value": original}
        assert not saved(page) and not protected_by_warning(page)
        close(page)
        # 在同一标签切页，实际下载的备份中不能带入未提交的文字。
        page.goto(base+'/#progress')
        with page.expect_download() as task:
            page.locator('[data-backup=save]').click()
        data = json.loads(task.value.path().read_text('utf8'))
        assert original not in json.dumps(data, ensure_ascii=False)
        page.goto(base+'/#studio')
        expect(note(page)).to_have_value(original)
        close(page)
        page.reload(wait_until='networkidle')
        expect(note(page)).to_have_value(original)

        other = studio()
        expect(note(other)).to_have_value('')
        assert not drafts(other)
        other.locator('#line-note').fill('另一页复核了主语')
        save(other)
        other.close()
        page.reload(wait_until='networkidle')
        expect(note(page)).to_have_value(original)
        expect(page.locator('#note-form [role=alert]')).to_contain_text('另一页已更新')
        expect(page.locator('#note-form blockquote')).to_have_text('另一页复核了主语')
        expect(page.locator('#note-form [type=submit]')).not_to_be_visible()
        shot(page, 'conflict')
        page.get_by_role('button', name='合并两份').click()
        merged = '另一页复核了主语\n'+original
        assert drafts(page)[0][1] == {"prior": "另一页复核了主语", "value": merged}
        save(page)
        assert drafts(page) == [] and saved(page) == [merged]

        # 空字符串有含义。退出对话框后换句、刷新，仍可以直接打开待清空的一句。
        note(page).fill('')
        close(page)
        seek(page, 12)
        pending = '先听后写 <strong>核对</strong> ' + 'w'*100
        note(page).fill(pending)
        close(page)
        assert len(drafts(page)) == 2
        page.reload(wait_until='networkidle')
        expect(note(page)).to_have_value(pending)
        expect(page.locator('[data-note-draft]')).to_contain_text('待清空')
        shot(page, 'pending')
        page.locator('[data-note-draft]').click()
        expect(page.locator('#line-note')).to_have_value('')
        expect(page.locator('[data-note-draft] strong')).to_have_count(0)
        expect(page.locator('[data-note-draft]')).to_contain_text('<strong>核对</strong>')
        save(page)
        assert not saved(page) and len(drafts(page)) == 1
        expect(note(page)).to_have_value(pending)
        page.locator('[data-note-reset]').click()
        assert not drafts(page)
        close(page)

        # 模拟正式记录配额不足。保存报错不能抹掉已暂存的输入，也不能留下半条正式笔记。
        seek(page, 0)
        note(page).fill('存储恢复后再交')
        page.evaluate("""()=>{const write=Storage.prototype.setItem;
          Storage.prototype.setItem=function(k,v){
            if(k==='tingye.study.v1'&&v.includes('存储恢复后再交'))throw new DOMException('quota','QuotaExceededError');
            return write.call(this,k,v);
          }}""")
        page.locator('#note-form [type=submit]').click()
        expect(page.locator('#note-form [role=alert]')).to_contain_text('写入失败')
        assert drafts(page)[0][1]['value']=='存储恢复后再交' and not saved(page)
        page.reload(wait_until='networkidle')
        expect(note(page)).to_have_value('存储恢复后再交')
        save(page)
        assert saved(page) == ['存储恢复后再交'] and not drafts(page)

        # 单句损坏不应破坏编辑器。仅内存草稿才需要离开提示，成功写入或撤回后必须移除。
        page.evaluate("k=>sessionStorage.setItem(k,'{')", key)
        expect(note(page)).to_have_value('存储恢复后再交')
        page.evaluate("""prefix=>{const write=Storage.prototype.setItem;
          Storage.prototype.setItem=function(k,v){
            if(this===sessionStorage&&k.startsWith(prefix))throw new DOMException('quota','QuotaExceededError');
            return write.call(this,k,v);
          };
          window.resumeDrafts=()=>{Storage.prototype.setItem=write};
        }""", PREFIX)
        page.locator('#line-note').fill('仅存本页')
        expect(page.locator('#note-state')).to_contain_text('未能暂存')
        assert protected_by_warning(page)
        close(page)
        expect(note(page)).to_have_value('仅存本页')
        page.locator('[data-note-reset]').click()
        assert not protected_by_warning(page)
        page.locator('#line-note').fill('仅存本页')
        assert protected_by_warning(page)
        page.evaluate('resumeDrafts()')
        page.locator('#line-note').fill('恢复暂存')
        assert not protected_by_warning(page)
        save(page)
        assert saved(page) == ['恢复暂存'] and not drafts(page)

        if width >= 1000:
            # 另一页先排队更新。本页在旧冲突框里点“用本页替换”，拿到写锁时必须再比一次。
            other = studio()
            expect(note(page)).to_have_value('恢复暂存')
            page.locator('#line-note').fill('排队中的新证据')
            note(other).fill('另一页第二次更新')
            save(other)
            page.locator('#note-form [type=submit]').click()
            expect(page.locator('#note-form blockquote')).to_have_text('另一页第二次更新')
            note(other).fill('另一页第三次更新')
            page.evaluate("""()=>new Promise(ready=>navigator.locks.request('tingye.study.v1',
                ()=>new Promise(release=>{window.releaseNotes=release;ready()})))""")
            try:
                other.locator('#note-form [type=submit]').click()
                expect(other.locator('#note-form [type=submit]')).to_be_disabled()
                page.get_by_role('button', name='用本页替换').click()
                expect(page.locator('#note-form [type=submit]')).to_be_disabled()
            finally:
                page.evaluate('releaseNotes()')
            expect(page.locator('#note-form blockquote')).to_have_text('另一页第三次更新')
            expect(page.locator('#line-note')).to_have_value('排队中的新证据')
            assert saved(page) == ['另一页第三次更新']
            page.get_by_role('button', name='采用另一页').click()
            expect(page.locator('#line-note')).to_have_value('另一页第三次更新')
            assert not drafts(page)
            other.close()
            print('排队期间再次更新，保留两份并提示重新确认通过')

        assert not errors, errors
        print(width, '刷新、冲突、合并、待清空、排除导出、损坏数据、双重配额和离开提示通过')
    finally:
        ctx.close()


if __name__ == '__main__':
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument('base')
    args.add_argument('out', type=Path)
    args.add_argument('width', type=int, nargs='*')
    a = args.parse_args()
    base = a.base.rstrip('/')
    origin = urlsplit(base)
    if origin.hostname not in ('127.0.0.1','::1','localhost') or origin.scheme != 'http' or \
       origin.username or origin.password or origin.path or origin.query or origin.fragment:
        args.error('仅接受本地回环 HTTP 地址')
    a.out.mkdir(exist_ok=True, parents=True)
    with sync_playwright() as sp:
        browser = sp.chromium.launch(channel='msedge', headless=True, args=['--mute-audio'])
        try:
            for w in a.width or (1366, 390, 320):
                check(browser, base, a.out, w)
        finally:
            browser.close()
