"""静音本机跟读对比测试。使用 Web Audio 合成信号喂给真正的 MediaRecorder，无物理麦克风。

python tests/browser/shadow_compare.py http://127.0.0.1:18836 <本地报告目录> [1366 390 320]
"""
import json
import os
from playwright.sync_api import expect,sync_playwright
from player_window import BASE,OUT,WIDTHS,SETUP,entry,ID

FAKE="""
// 在页面脚本执行前替换设备入口，信号只连接内存中的 MediaStreamDestination，绝不接扬声器。
const qa=window.recordQA={calls:0,streams:[],mode:'denied',released:0,urls:new Set(),takes:0,keys:new Set()};
qa.fake=async request=>{
  if(request.video||!request.audio)throw Error('意外的采集参数');
  qa.calls++;
  if(qa.mode==='denied')throw new DOMException('denied','NotAllowedError');
  if(qa.mode==='delayed')await new Promise(resolve=>qa.approve=resolve);
  const ctx=new AudioContext(),osc=ctx.createOscillator(),gain=ctx.createGain(),target=ctx.createMediaStreamDestination();
  osc.frequency.setValueAtTime(175,ctx.currentTime);
  osc.frequency.linearRampToValueAtTime(245,ctx.currentTime+.4);
  osc.frequency.linearRampToValueAtTime(160,ctx.currentTime+1.3);
  gain.gain.value=.22;
  gain.gain.setValueAtTime(0,ctx.currentTime+.4);
  gain.gain.setValueAtTime(.18,ctx.currentTime+.86);
  osc.connect(gain);gain.connect(target);osc.start();await ctx.resume();
  const stream=target.stream;qa.streams.push(stream);
  for(const track of stream.getTracks()){
    const original=track.stop.bind(track);
    track.stop=()=>{if(track.readyState!=='ended'){qa.released++;osc.stop();ctx.close();}original();};
  }
  return stream;
};
Object.defineProperty(navigator.mediaDevices,'getUserMedia',{value:qa.fake,configurable:false});
const originalURL=URL.createObjectURL.bind(URL),remove=URL.revokeObjectURL.bind(URL);
URL.createObjectURL=blob=>{const url=originalURL(blob);if(blob.type.startsWith('audio/'))qa.urls.add(url);return url;};
URL.revokeObjectURL=url=>{qa.urls.delete(url);remove(url);};
const set=Storage.prototype.setItem;
Storage.prototype.setItem=function(k,v){qa.keys.add(k);return set.call(this,k,v);};
const playSafely=HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play=function(...args){
  if(this.src.startsWith('blob:')){qa.takes++;qa.replay=this;}
  return playSafely.apply(this,args);
};
"""

def check(browser,width):
    phone=width<600
    ctx=browser.new_context(viewport={'width':width,'height':720 if phone else 880},is_mobile=phone,has_touch=phone,
        reduced_motion='reduce',locale='zh-CN',permissions=[])
    ctx.add_init_script(SETUP+FAKE)
    if os.environ.get('LISTEN_AXE'):ctx.add_init_script(path=os.environ['LISTEN_AXE'])
    if width==320:ctx.add_init_script("localStorage.setItem('tingye.theme','dark');localStorage.setItem('tingye.look','warm');")
    requests=[]
    def route(r):
        url=r.request.url
        if url.startswith('blob:'):r.continue_();return
        if not url.startswith(BASE+'/') or '/api/explain' in url or r.request.method not in ['GET','HEAD']:
            requests.append('denied');r.abort();return
        if '/api/shadow/' in url or '/api/pitch/' in url:requests.append(url)
        r.continue_()
    ctx.route('**/*',route)
    p=ctx.new_page()
    p.set_default_timeout(6000)
    errors=[]
    p.on('pageerror',lambda ex:errors.append(str(ex)))
    loc=p.locator
    panel=loc('dialog.ls-compare')
    def field(key):return panel.locator(f'[data-sc="{key}"]')
    def click(key):
        if phone:field(key).tap()
        else:field(key).click()
    def open_panel():
        loc('#listening-session [data-do=compare]').click()
        expect(panel).to_be_visible()
    def recording():
        assert p.evaluate('navigator.mediaDevices.getUserMedia===recordQA.fake')
        click('record');expect(field('record')).to_have_text('停止录音')
    def off():
        p.wait_for_function('()=>recordQA.streams.length===recordQA.released&&recordQA.streams.every(s=>!s.active)')
    def available():
        off();expect(field('take')).to_be_visible()
        expect(field('take-graph')).to_be_visible()
        assert p.evaluate('recordQA.urls.size===1')
    def snap(label):
        p.screenshot(path=OUT/f'shadow-{width}-{label}.png')
        assert panel.evaluate('el=>el.scrollWidth<=el.clientWidth+1')
        if os.environ.get('LISTEN_AXE'):
            issues=panel.evaluate("async el=>(await axe.run(el)).violations.map(v=>v.id)")
            assert not issues,issues
    try:
        entry(p)
        loc('#listen-mode').select_option('intensive')
        assert not requests
        assert p.evaluate('navigator.mediaDevices.getUserMedia===recordQA.fake')
        open_panel()
        expect(field('original-graph')).to_be_visible()
        assert requests==[BASE+'/api/shadow/'+ID]
        field('record').evaluate('b=>b.click()')
        assert p.evaluate('recordQA.calls===0')
        click('record');expect(field('status')).to_contain_text('未获得')
        p.evaluate("recordQA.mode='ok'")
        recording();p.wait_for_timeout(1400);click('record')
        available()
        expect(field('pitch')).to_be_visible()
        expect(field('pauses')).to_contain_text('跟读 1 次')
        assert all(field(path).get_attribute('d').startswith('M') for path in ['source-path','voice-path'])
        assert requests==[BASE+'/api/shadow/'+ID,BASE+'/api/pitch/'+ID]
        snap('pair')
        click('both')
        p.wait_for_function('()=>recordQA.takes===1&&recordQA.replay.ended')
        assert p.evaluate("document.querySelector('#audio').paused&&recordQA.replay.muted")
        # 放弃重录时不能销毁上一条已确认的录音。
        recording();click('cancel');available()
        recording();p.wait_for_timeout(620);click('record');available()
        assert requests.count(BASE+'/api/pitch/'+ID)==1
        click('remove');assert p.evaluate('recordQA.urls.size===0')
        expect(field('pitch')).to_be_hidden()
        assert field('voice-path').get_attribute('d')==''
        recording()
        p.evaluate("""()=>{const b=new BroadcastChannel('tingye.audio.focus.v1');
          b.postMessage({from:'other',at:performance.timeOrigin+performance.now(),exam:true});b.close()}""")
        off()
        expect(field('status')).to_contain_text('取消')
        # 后台和异页模考必须立刻清理。模拟可见性事件，不操作用户桌面或真实考试。
        recording()
        p.evaluate("""()=>{Object.defineProperty(document,'hidden',{value:true,configurable:true});
          document.dispatchEvent(new Event('visibilitychange'));delete document.hidden}""")
        off();expect(panel).not_to_be_visible()
        open_panel();recording()
        p.evaluate("dispatchEvent(new StorageEvent('storage',{key:'tingye.exam.v1',newValue:'{}'}))")
        off();expect(panel).not_to_be_visible()
        p.evaluate("recordQA.mode='delayed'")
        open_panel();click('record');expect(field('record')).to_have_text('取消申请')
        prior=p.evaluate('recordQA.released')
        p.keyboard.press('Escape');expect(panel).not_to_be_visible()
        p.evaluate('recordQA.approve()')
        p.wait_for_function('(n)=>recordQA.released===n+1',arg=prior)
        off()
        if width==1366:
            p.evaluate("recordQA.mode='ok'")
            open_panel();recording()
            expect(field('take')).to_be_visible(timeout=12000)
            available();click('close');off()
            assert p.evaluate('recordQA.urls.size===0')
        p.route(BASE+'/api/shadow/*',lambda r:r.fulfill(status=404))
        p.route(BASE+'/api/pitch/*',lambda r:r.fulfill(status=404))
        open_panel()
        expect(field('original-hint')).to_contain_text('尚无波形')
        p.evaluate("recordQA.mode='ok'")
        recording();p.wait_for_timeout(600);click('record');available()
        expect(field('pitch-hint')).to_contain_text('暂时没有原声语调')
        click('close')
        assert 'denied' not in requests and not errors,(requests,errors)
        report=p.evaluate("""()=>({calls:recordQA.calls,syntheticStreams:recordQA.streams.length,
          released:recordQA.released,objectURLs:recordQA.urls.size,replays:recordQA.takes,keys:[...recordQA.keys]})""")
        assert report['objectURLs']==0 and not any('shadow' in k or 'recording' in k for k in report['keys'])
        (OUT/f'shadow-{width}.json').write_text(json.dumps(report,indent=2),'utf8')
        print(width,'synthetic MediaRecorder, permissions, compare, focus, cancellation and cleanup OK',report,flush=True)
    except Exception:
        p.screenshot(path=OUT/f'shadow-{width}-failed.png')
        print('browser errors',errors,flush=True)
        raise
    finally:
        ctx.close()

if __name__=='__main__':
    with sync_playwright() as runtime:
        browser=runtime.chromium.launch(channel='msedge',headless=True,args=['--mute-audio','--use-fake-device-for-media-stream'])
        try:
            for width in WIDTHS:check(browser,width)
        finally:
            browser.close()
