"""在回环比较同一套题库的两个构建。每轮独立上下文，冷、暖访问和一次跨页面进入整卷。"""
import argparse,json
from pathlib import Path
from statistics import median
from playwright.sync_api import sync_playwright

INIT="""(()=>{
  const url=location.pathname;
  const test=url.includes('/practice/')?()=>document.querySelector('#q1 button')&&document.querySelector('#part-writing textarea'):
    location.hash==='#studio'?()=>document.querySelector('#sentences .sentence')&&document.querySelector('.q-prompt'):
    ()=>document.querySelectorAll('.paper-series a').length===72;
  window.__bench={ready:null,shift:0,long:0,moving:[]};
  for (const type of ['layout-shift','longtask']) {
    try{new PerformanceObserver(rows=>{for(const row of rows.getEntries()){
      if(type==='layout-shift'&&!row.hadRecentInput){
        window.__bench.shift+=row.value;
        window.__bench.moving.push([row.startTime,...row.sources.map(s=>[
          s.node?.id||s.node?.className||s.node?.nodeName,s.previousRect.x,s.previousRect.y,
          s.currentRect.x,s.currentRect.y])]);
      }
      if(type==='longtask')window.__bench.long+=row.duration;
    }}).observe({type,buffered:true})}catch{}
  }
  const ready=()=>{
    if(!test())return;
    observer.disconnect();
    requestAnimationFrame(()=>requestAnimationFrame(()=>{window.__bench.ready=performance.now()}));
  };
  const observer=new MutationObserver(ready);
  observer.observe(document,{childList:true,subtree:true});
  addEventListener('DOMContentLoaded',ready,{once:true});
})();"""

def page_sample(page,url):
    page.goto(url,wait_until='domcontentloaded',timeout=45000)
    page.wait_for_function('()=>Boolean(window.__bench.ready)',timeout=40000)
    page.wait_for_timeout(410)
    return page.evaluate("""()=>{
        const files=[...performance.getEntriesByType('navigation'),...performance.getEntriesByType('resource')]
          .filter(r=>r.name.startsWith(location.origin+'/')).map(r=>[r.name.slice(location.origin.length),r.transferSize,r.encodedBodySize,r.duration]);
        return {ms:Math.round(window.__bench.ready),fcp:Math.round(performance.getEntriesByName('first-contentful-paint')[0]?.startTime||0),
          cls:+window.__bench.shift.toFixed(4),longMs:window.__bench.long,bytes:files.reduce((n,f)=>n+f[1],0),
          requests:files.filter(r=>r[1]>0).length,moving:window.__bench.moving,files}
    }""")

def sample(browser,port,width,latency,mbps):
    ctx=browser.new_context(viewport={'width':width,'height':844},locale='zh-CN',
           is_mobile=width<600,has_touch=width<600,service_workers='block')
    try:
        ctx.add_init_script(INIT)
        p=ctx.new_page()
        errors=[]
        p.on('pageerror',lambda e:errors.append(str(e)))
        if latency or mbps:
            cdp=ctx.new_cdp_session(p)
            cdp.send('Network.enable')
            cdp.send('Network.emulateNetworkConditions',{'offline':False,'latency':latency,
                'downloadThroughput':mbps*125000 if mbps else -1,'uploadThroughput':mbps*125000 if mbps else -1})
        base='http://127.0.0.1:'+str(port)
        result={'cold':page_sample(p,base+'/')}
        paper=p.locator('a[href*="cet4-2021-12-1"]').last.get_attribute('href')
        assert paper.startswith('/') and not paper.startswith('//'),paper
        p.goto('about:blank')
        result['warm']=page_sample(p,base+'/')
        result['practice']=page_sample(p,base+paper)
        if errors:raise AssertionError(errors)
        return result
    finally:
        ctx.close()

def summary(all_rows):
    return {name:{state:{key:median(r[state][key] for r in rows)
       for key in ('ms','fcp','bytes','requests','cls','longMs')} for state in rows[0]}
       for name,rows in all_rows.items() if rows}

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('old',type=int)
    parser.add_argument('new',type=int)
    parser.add_argument('output',type=Path)
    parser.add_argument('--rounds',type=int,default=5)
    parser.add_argument('--width',type=int,default=1366)
    parser.add_argument('--rtt',type=int,default=60)
    parser.add_argument('--mbps',type=int,default=10)
    args=parser.parse_args()
    settings={k:v for k,v in vars(args).items() if k!='output'}
    all_rows={'before':[],'after':[]}
    args.output.parent.mkdir(exist_ok=True,parents=True)
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge',headless=True,args=['--mute-audio','--disable-background-networking',
            '--no-proxy-server','--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'])
        try:
            settings['browser']=browser.version
            for i in range(args.rounds):
                pairs=[('before',args.old),('after',args.new)]
                for key,port in pairs[::1 if i%2==0 else -1]:
                    row=sample(browser,port,args.width,args.rtt,args.mbps)
                    all_rows[key].append(row)
                    print(i,key,[(s,r['ms'],r['bytes'],r['requests']) for s,r in row.items()],flush=True)
                    args.output.write_text(json.dumps({'settings':settings,'medians':summary(all_rows),
                      'results':all_rows},indent=2),encoding='utf8')
            print(json.dumps(summary(all_rows),ensure_ascii=False))
        finally:
            browser.close()
