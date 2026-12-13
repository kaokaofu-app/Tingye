"""合成词表导入、存储故障、并发撤销与小屏复查。只连接本机，禁止外放。"""
import argparse
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import expect, sync_playwright


def check(browser,base,out,width):
    ctx=browser.new_context(viewport={'width':width,'height':740},locale='zh-CN',service_workers='block',
                            is_mobile=width<600,has_touch=width<600,reduced_motion='reduce')
    blocked,errors=[],[]
    def local(route):
        request=route.request
        if request.method=='GET' and request.url.startswith((base+'/','data:','blob:')):
            return route.continue_()
        blocked.append(urlsplit(request.url).hostname)
        route.abort()
    ctx.route('**/*',local)
    ctx.add_init_script("""
      HTMLMediaElement.prototype.play=function(){this.muted=true;return Promise.resolve()};
      // 只模拟新批次写入时出错，单独记录实际带新增词条的写入。
      const save=Storage.prototype.setItem;
      window.testWrites=0;
      Storage.prototype.setItem=function(key,data){
        if(key==='tingye.study.v1'&&JSON.parse(data)?.words?.incoming){
          if(window.failSave)throw new DOMException('synthetic','QuotaExceededError');
          window.testWrites++;
        }
        return save.apply(this,arguments);
      };
    """)
    p=ctx.new_page()
    p.set_default_timeout(8500)
    p.on('pageerror',lambda error:errors.append(str(error)))
    form=p.locator('#word-import')
    confirm=form.locator('[type=submit]')
    cancel=form.locator('[data-wi=cancel]')
    warning=form.locator('[role=alert]')
    sample=form.locator('[data-wi=sample]')
    def words():
        return p.evaluate("JSON.parse(localStorage.getItem('tingye.study.v1'))?.words||{}")
    def start():
        p.locator('[data-wb=import]:visible').click()
        expect(form).to_be_visible()
        p.wait_for_function("document.querySelector('link[data-word-import-style]')?.sheet!=null")
    def upload(name,content):
        data=content.encode('utf8') if isinstance(content,str) else content
        form.locator('[type=file]').set_input_files({'name':name,'buffer':data,'mimeType':'text/plain'})
    def shot(name):
        dimensions=p.evaluate("""()=>{
          const d=document.querySelector('#dialog');
          return [document.documentElement.scrollWidth-innerWidth,d.scrollWidth-d.clientWidth];
        }""")
        assert max(dimensions)<=1,(name,dimensions)
        p.screenshot(path=out/f'import-{width}-{name}.png')
    def click_submit():
        confirm.click()
        expect(form).not_to_be_visible()
    try:
        p.goto(base+'/#vocab',wait_until='networkidle')
        start()
        shot('start')
        with p.expect_file_chooser() as chooser:
            form.locator('[data-wi=choose]').click()
        chooser.value.set_files({'name':'oversize.csv','buffer':bytes(4*1024*1024+1),'mimeType':'text/csv'})
        expect(warning).to_contain_text('4 MB')
        upload('broken.csv','word,meaning\nhello,"world')
        expect(warning).to_contain_text('引号')
        expect(confirm).to_be_disabled()
        upload('old.tsv','释义\t编号\t英文\r\n原有释义\t1\tlegacy'.encode('gb18030'))
        expect(sample).to_contain_text('原有释义')
        expect(form.locator('[name=term]')).to_have_value('2')
        expect(form.locator('[name=meaning]')).to_have_value('0')
        expect(form.locator('[data-wi=format] summary')).to_contain_text('GB18030')
        cancel.click()
        assert words()=={}
        start()
        # 无法读取文件时换回相同文件可恢复。
        p.evaluate("()=>{window.readFile=File.prototype.arrayBuffer;File.prototype.arrayBuffer=()=>Promise.reject(Error())}")
        upload('test.csv','first,second')
        expect(warning).to_contain_text('重新选择')
        p.evaluate("()=>{File.prototype.arrayBuffer=window.readFile}")
        upload('test.csv','\ufeff编号,释义,原文\n1,原有释义,legacy')
        expect(confirm).to_be_enabled()
        click_submit()
        assert words()['legacy']['meaning']=='原有释义'
        # 使用网站真实的复习排程，后续重复词不能把它初始化。
        p.locator('[data-wb=review]').click()
        p.locator('[data-turn]').click()
        p.locator('[data-rating="3"]').click()
        p.locator('.wb-done').wait_for()
        p.keyboard.press('Escape')
        old=words()['legacy']
        assert old['review']['reps']==1
        start()
        upload('columns.txt','id|Chinese notes|expression\n1|手动列|manual')
        expect(confirm).to_be_enabled()
        form.locator('[name=header]').check()
        form.locator('[name=meaning]').select_option('0')
        expect(warning).to_contain_text('不同的列')
        expect(confirm).to_be_disabled()
        form.locator('[name=term]').select_option('2')
        form.locator('[name=meaning]').select_option('1')
        expect(sample).to_contain_text('manual')
        form.locator('[data-wi=format] summary').click()
        form.locator('[name=separator]').select_option('comma')
        expect(warning).to_contain_text('两列')
        form.locator('[name=separator]').select_option('pipe')
        expect(confirm).to_be_enabled()
        upload('import.csv','英文,释义\nLegacy,错误替换\nincoming,"一行，带逗号\n第二行"\nINCOMING,重复\nother,另一页\n'
              'inert,<img src=/never-export>\nzero,=2+2\nlow,低的\nhouse,房屋\nsixth,第六')
        expect(confirm).to_have_text('导入 6 个词')
        expect(sample).to_contain_text('<img src=/never-export>')
        assert not sample.locator('img').count()
        shot('preview')
        form.locator('[data-wi=next]').click()
        expect(sample).to_contain_text('sixth')
        form.locator('[data-wi=prev]').click()
        form.locator('[data-wi=skips] summary').click()
        expect(form.locator('[data-wi=skips]')).to_contain_text('生词本已有')
        # 在另一标签页通过真实编辑器收藏预览中的词条。
        other=ctx.new_page()
        other.on('pageerror',lambda error:errors.append(str(error)))
        other.goto(base+'/#vocab',wait_until='networkidle')
        other.locator('[data-wb=new]').first.click()
        other.fill('#edit-vocab [name=term]','other')
        other.fill('#edit-vocab [name=definition]','另一页保留')
        other.click('#edit-vocab [type=submit]')
        expect(other.locator('#edit-vocab')).not_to_be_visible()
        p.bring_to_front()
        before=words()
        assert before['other']['meaning']=='另一页保留'
        p.evaluate("window.failSave=true")
        confirm.click()
        expect(warning).to_contain_text('存储')
        expect(confirm).to_be_enabled()
        assert words()==before and p.evaluate("window.testWrites")==0
        p.evaluate("window.failSave=false")
        click_submit()
        assert p.evaluate("window.testWrites")==1
        now=words()
        assert len(now)==7 and now['legacy']==old and now['other']==before['other']
        assert now['incoming']['meaning']=='一行，带逗号\n第二行' and 'zero' not in now
        p.reload(wait_until='networkidle')
        assert words()==now
        # 导入排队期间取消，另一标签释放锁后不得背着用户写入。
        other.evaluate("""()=>{navigator.locks.request('tingye.study.v1',()=>new Promise(r=>{window.unlock=r;}))}""")
        other.wait_for_function("typeof window.unlock==='function'")
        start()
        upload('anki.txt','#separator:Tab\n#deck:听页 · 生词\n#html:true\n"cancelled"\t"取消 &amp; 撤销<br><br><small>材料来源</small>"')
        expect(sample).to_contain_text('取消 & 撤销')
        expect(sample).not_to_contain_text('材料来源')
        confirm.click()
        p.wait_for_function("async()=>(await navigator.locks.query()).pending.some(l=>l.name==='tingye.study.v1')")
        cancel.click()
        other.evaluate("window.unlock()")
        p.wait_for_function("""async()=>{const q=await navigator.locks.query();
          return ![...q.held,...q.pending].some(l=>l.name==='tingye.study.v1')}""")
        assert words()==now
        assert not blocked and not errors,(blocked,errors)
        print(width,'CSV/GB18030/Anki, mapping, retry, one write, concurrency, cancellation OK',flush=True)
    except Exception:
        p.screenshot(path=out/f'import-{width}-failure.png')
        print(errors,blocked,flush=True)
        raise
    finally:
        ctx.close()


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('base')
    parser.add_argument('out',type=Path)
    parser.add_argument('widths',nargs='*',type=int)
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
                check(browser,base,args.out,width)
        finally:
            browser.close()
