import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCatalog, existingFileUnder } from './service/library.mjs';
import { previousUI } from './service/previous-ui.mjs';
import { sendCatalogJson, sendStaticText, notModified, encodingFor } from './service/json-content.mjs';
import { createTutor, readRequest, RequestError } from './service/tutor.mjs';
import { createPaperRepository } from './service/papers.mjs';
import { reviewEvidence, checkDictation, practiceView } from './service/listening-review.mjs';
import { AI_LIMIT, createPairing, forwardedRequest } from './service/pairing.mjs';

const projectFolder = path.dirname(fileURLToPath(import.meta.url));
const types = new Map(Object.entries({
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.ico': 'image/x-icon', '.avif': 'image/avif',
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav',
  '.ogg': 'audio/ogg', '.oga': 'audio/ogg', '.opus': 'audio/ogg', '.flac': 'audio/flac', '.webm': 'audio/webm'
}));
const loopback = host => ['localhost', '127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(host);
const localAuthority = value => /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i.test(value ?? '');

function directLocalRequest(req) {
  if (!loopback(req.socket.remoteAddress) || !localAuthority(req.headers.host)) return false;
  if (forwardedRequest(req) || req.headers['sec-fetch-site'] === 'cross-site') return false;
  for (const address of [req.headers.origin, req.headers.referer]) {
    if (!address) continue;
    try {
      if (new URL(address).origin !== 'http://' + req.headers.host) return false;
    } catch { return false; }
  }
  return true;
}

function requestPath(req) {
  let pathname;
  try { pathname = decodeURIComponent((req.url ?? '').split('?')[0]); } catch { throw new RequestError(400, '地址无效。'); }
  if (!pathname.startsWith('/') || pathname.startsWith('//') || /[\\:\x00-\x1f]/.test(pathname)
    || pathname.split('/').some(part => part.startsWith('.'))) throw new RequestError(404, '找不到这个地址。');
  return pathname;
}

function json(req, res, status, data) {
  if (res.destroyed) return;
  const content = Buffer.from(JSON.stringify(data));
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8', 'Content-Length': content.length,
    'Cache-Control': 'private, no-store'
  });
  res.end(req.method === 'HEAD' ? undefined : content);
}

function byteRange(header, size) {
  // 非字节单位不适用于播放器，按完整表示返回。本站只实现单个连续字节段。
  if (!header || !/^bytes=/i.test(header)) return null;
  const parts = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!parts || (!parts[1] && !parts[2]) || !size) throw new RequestError(416, '音频范围无效。');
  const start = parts[1] ? Number(parts[1]) : size - Math.min(Number(parts[2]), size);
  const end = parts[1] && parts[2] ? Number(parts[2]) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) {
    throw new RequestError(416, '音频范围超出文件长度。');
  }
  return { start, end: Math.min(end, size - 1) };
}

// 已发布版本在安装时逐文件验过摘要。旧版本和本机工程没有清单，继续使用原有私有缓存规则。
function releaseLookup(root, enabled) {
  const filename=path.join(root,'service','release-index.json');
  if(!enabled||!existsSync(filename))return {digest:()=>null,previous:()=>null};
  const release=JSON.parse(readFileSync(filename,'utf8'));
  if(release?.format!=='tingye-release-v1'||!release.files||typeof release.files!=='object')throw Error('听页发布清单格式错误');
  function digest(key,asset){
    if(!Object.hasOwn(release.files,key))throw new RequestError(404,'这个资源未随当前版本发布。');
    const row=release.files[key];
    if(!Array.isArray(row)||row[0]!==asset.size||!/^[0-9a-f]{64}$/.test(row[1])){
      throw new RequestError(503,'资源与当前版本不一致，请稍后重试。');
    }
    return row[1];
  }
  return {digest,previous:previousUI(root,release)};
}

function immutableUrl(url, digest) {
  if(!digest)return false;
  const [name,query]=url.split('?');
  // 只长期缓存实际匹配的内容指纹。HTML、未带版本号的静态资源和接口仍要重新验证。
  return /^\/ty-[\w-]+-(?:[A-Z0-9]{8}|[a-f0-9]{16})\.js$/.test(name) ||
    (/\.(?:m?js|css|json|svg|woff2?|wasm)$/.test(name)&&query==='v='+digest.slice(0,16));
}

async function serveFile(req, res, asset, mime, privateAsset, digest=null) {
  const { file, size } = asset;
  const cacheControl=privateAsset?'private, no-store':immutableUrl(req.url,digest)?'public, max-age=31536000, immutable':'no-cache';
  if (!privateAsset && size <= 2_000_000 && /^(text\/|application\/(?:javascript|json)|image\/svg\+xml)/.test(mime)) {
    return sendStaticText(req,res,asset,mime,cacheControl);
  }
  // 插画和词条共用一个分片，复用音频的 Range 校验，每次只取一张卡。
  const isMedia = mime.startsWith('audio/') || mime === 'application/pdf' || file.endsWith('.atlas');
  // 语法字典只保留一份预压缩包。常用浏览器直接接收 gzip，旧客户端才做流式解压。
  const packed=mime==='application/wasm'&&file.endsWith('.wasm.gz');
  const encoding=packed?encodingFor(req.headers['accept-encoding'],size,['gzip']):'identity';
  if(packed)res.setHeader('Vary','Accept-Encoding');
  if(!encoding)throw new RequestError(406,'请允许接收 gzip 或未压缩格式。');
  const inflate=packed&&encoding==='identity';
  const tag=digest&&!privateAsset?'"'+digest+(inflate?'-decoded':'')+'"':null;
  if(isMedia)res.setHeader('Accept-Ranges', 'bytes');
  if(tag){
    res.setHeader('ETag',tag);
    if(notModified(req,tag)){
      res.writeHead(304,{'Cache-Control':cacheControl});
      return res.end();
    }
  }
  let range;
  // HEAD 不裁切。若客户端持有另一版本的前半段，必须整段重取，不能拼接两次发布的音频。
  const since=req.headers['if-range'];
  if (isMedia && req.method==='GET' && (since===undefined || (tag && since===tag))) {
    try { range = byteRange(req.headers.range, size); }
    catch (error) {
      res.setHeader('Content-Range', 'bytes */' + size);
      throw error;
    }
  }
  const length = range ? range.end - range.start + 1 : size;
  if (range) res.setHeader('Content-Range', 'bytes ' + range.start + '-' + range.end + '/' + size);
  res.writeHead(range ? 206 : 200, {
    ...(inflate?{}:{'Content-Length':length}), 'Content-Type': mime,
    ...(encoding==='gzip'?{'Content-Encoding':'gzip'}:{}),
    'Cache-Control': cacheControl
  });
  if (req.method === 'HEAD' || !length) return res.end();
  if(inflate)return pipeline(createReadStream(file),createGunzip(),res);
  await pipeline(createReadStream(file, range ?? {}), res);
}

function allowMethod(req, res, methods) {
  if (!methods.includes(req.method)) {
    res.setHeader('Allow', methods.join(', '));
    throw new RequestError(405, '此地址不支持这种请求。');
  }
}

export function createListeningServer({
  root = projectFolder, host = '127.0.0.1', publicMode = false,
  publicOrigin = '', fetchImpl = fetch, timeout = 45000, pairPort = 18779
} = {}) {
  const shared = publicMode || !loopback(host) || Boolean(publicOrigin);
  const {digest:publishedDigest,previous}=releaseLookup(root,publicMode);
  const studyRoomAvailable = existsSync(path.join(root, '.study-room-enabled'));
  if (publicOrigin && (new URL(publicOrigin).origin !== publicOrigin || !publicOrigin.startsWith('https://'))) {
    throw new Error('SITE_ORIGIN 需要完整的 HTTPS 来源，例如 https://example.com（末尾无斜线）。');
  }
  // 公网发布切换版本时会重启服务，本机导入编辑的题组仍定期重读。
  const library = createCatalog(root, publicMode);
  // 只在首次进入跟读对比后加载峰值，不重复解码整卷，也不按用户提交的字符串拼磁盘路径。
  const waveBanks=new Map();
  async function shadowData(lesson,pitch){
    if(!lesson)return;
    // 文件名只能来自这两个常量。题组来自当前版本白名单，未知录音无需加载数据文件。
    const file=pitch?'shadow-pitch.json':'shadow-peaks.json';
    if(!waveBanks.has(file))waveBanks.set(file,readFile(path.join(root,'service',file),'utf8').then(JSON.parse));
    const request=waveBanks.get(file);
    let peaks;
    try{peaks=await request;}catch{
      if(waveBanks.get(file)===request)waveBanks.delete(file);
      return;
    }
    if(!peaks||!Object.hasOwn(peaks,lesson.id)||typeof peaks[lesson.id]!=='string')return;
    const samples=Buffer.from(peaks[lesson.id],'base64');
    if(samples.length&&Math.abs(samples.length-lesson.audio.duration*(pitch?16:50))<(pitch?12:35))return samples;
  }
  const readPaper = createPaperRepository(root, publicMode);
  const explain = createTutor(fetchImpl, timeout);
  const handle = async (req, res, phone) => {
    res.setHeader('X-Listening-Desk', '1');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    // 只有听页自身的跟读按钮可请求录音，嵌入的外站页面不继承麦克风权限。
    res.setHeader('Permissions-Policy', 'microphone=(self), camera=(), geolocation=()');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-src 'self' https://study.kaokaofu.top; frame-ancestors 'none'; form-action 'self'; base-uri 'none'");
    try {
      const pathname = requestPath(req);
      if (phone) {
        if (!pairing?.networkOK(req)) throw new RequestError(403, '请通过电脑显示的局域网地址连接。');
        if (pathname === '/pair' || pathname === '/pair/bootstrap.js') {
          allowMethod(req,res,['GET','HEAD']);
          if (pathname === '/pair' && pairing.sessionOK(req)) {
            res.writeHead(302,{ Location:'/', 'Cache-Control':'no-store' });
            return res.end();
          }
          const script = pathname !== '/pair';
          const file = await existingFileUnder(path.join(projectFolder,'service'),[script ? 'pair-browser.js' : 'pair.html']);
          if (!file) throw new RequestError(503,'手机连接页暂时不可用。');
          return await serveFile(req,res,file,types.get(script ? '.js' : '.html'),true);
        }
        if (pathname === '/api/pair/claim') {
          allowMethod(req,res,['POST']);
          if (req.headers.origin !== 'http://' + req.headers.host) throw new RequestError(403,'请在手机连接页完成配对。');
          const { token } = await readRequest(req);
          return json(req,res,200,pairing.claim(req,res,token));
        }
        if (!pairing.sessionOK(req)) {
          if (req.method === 'GET' && (pathname==='/' || pathname==='/index.html')) {
            res.writeHead(302,{ Location:'/pair', 'Cache-Control':'no-store' });
            return res.end();
          }
          throw new RequestError(401, '请先用电脑显示的链接完成手机配对。');
        }
      }
      const local = !phone && !shared && directLocalRequest(req);
      if (pathname === '/study-room' || pathname === '/study-room/') {
        allowMethod(req, res, ['GET', 'HEAD']);
        if (!studyRoomAvailable) throw new RequestError(404, '研习室暂未开放。');
        // 保留旧书签和题目片段，入口回到听页外壳，访客会话仍由研习室管理。
        res.writeHead(302, { Location: '/?view=study-room', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
        return res.end();
      }
      const privateLibrary = local || phone;
      if(pathname==='/api/study/dictation'){
        allowMethod(req,res,['POST']);
        const expectedOrigin=privateLibrary?'http://'+req.headers.host:publicOrigin;
        if(!expectedOrigin||req.headers.origin!==expectedOrigin)throw new RequestError(403,'请从本站精听页核对。');
        const {lessonId,sentenceId,typed}=await readRequest(req);
        if(typeof typed!=='string'||!typed.trim()||typed.length>4000)throw new RequestError(400,'请填写这一句的听写，最多 4000 字符。');
        const collection=await library(privateLibrary);
        const sentence=collection.byId.get(String(lessonId))?.sentences.find(s=>String(s.id)===String(sentenceId));
        if(!sentence)throw new RequestError(404,'找不到对应原句。');
        const result=checkDictation(sentence.en,typed);
        if(!result)throw new RequestError(400,'这段听写超出单句范围。');
        return json(req,res,200,result);
      }
      if (pathname === '/api/papers' || pathname.startsWith('/api/papers/') || pathname.startsWith('/paper-files/')) {
        allowMethod(req,res,['GET','HEAD']);
        const match=/^\/api\/papers\/(cet[46]-\d{4}-\d{2}-[123])\/evidence\/(\d{1,2})$/.exec(pathname);
        if(match){
          const paper=(await readPaper('/api/papers/'+match[1],!privateLibrary))?.data;
          const lesson=paper?.listening&&(await library(privateLibrary)).byId.get((paper.listening.materialPaper||paper.id)+'-full');
          const clip=reviewEvidence(paper,lesson,Number(match[2]));
          if(!clip)throw new RequestError(404,'尚未核实这道题的原声依据。');
          return json(req,res,200,clip);
        }
        const resource = await readPaper(pathname,!privateLibrary);
        if (!resource) throw new RequestError(404,'这份本地试卷暂时无法打开。');
        if (resource.file) {
          // 只有发布清单和卷面均有记录的原卷才可在浏览器校验复用。本机原卷仍为 no-store。
          const digest=publishedDigest('published-papers/assets/'+path.basename(resource.file.file),resource.file);
          return await serveFile(req,res,resource.file,resource.type,!digest,digest);
        }
        const paper=resource.data;
        if(paper?.listening?.materialPaper && new URLSearchParams(req.url.split('?')[1]).get('view')==='practice'){
          let lesson;
          try{
            lesson=(await library(privateLibrary)).byId.get(paper.listening.materialPaper+'-full');
          }catch{ /* 原声目录暂时离线时，仍能查看原卷、写作和已经保存的成绩。 */ }
          return await sendCatalogJson(req,res,practiceView(paper,lesson),publicMode);
        }
        return await sendCatalogJson(req,res,paper,publicMode);
      }
      if (pathname === '/api/context') {
        allowMethod(req,res,['GET','HEAD']);
        const mobileAI = privateLibrary ? pairing.aiInfo() : {pairedAi:false,aiProvider:null,aiModel:null,aiRemaining:0,aiLimit:AI_LIMIT};
        return json(req,res,200,{access:phone?'phone':local?'desktop':'public',canPair:local,
          aiAvailable:phone ? mobileAI.pairedAi && mobileAI.aiRemaining>0 : local || Boolean(publicOrigin), ...mobileAI});
      }
      if (['/api/pair/info','/api/pair/start','/api/pair/stop','/api/pair/ai'].includes(pathname)) {
        if (!pairing || !local) throw new RequestError(403, '请在电脑本机页面管理手机连接。');
        if (pathname === '/api/pair/info') {
          allowMethod(req,res,['GET','HEAD']);
          return json(req,res,200,pairing.info());
        }
        allowMethod(req,res,['POST']);
        if (req.headers.origin !== 'http://' + req.headers.host) throw new RequestError(403, '请从电脑本机页面管理配对。');
        if (pathname === '/api/pair/stop') return json(req,res,200,await pairing.stop());
        if (pathname === '/api/pair/ai') return json(req,res,200,pairing.authorizeAI(await readRequest(req)));
        const { address } = await readRequest(req);
        return json(req,res,200,await pairing.start(address));
      }
      if (pathname.startsWith('/api/shadow/')||pathname.startsWith('/api/pitch/')) {
        allowMethod(req,res,['GET','HEAD']);
        const catalog=await library(privateLibrary);
        const pitch=pathname.startsWith('/api/pitch/');
        const samples=await shadowData(catalog.byId.get(pathname.slice(pitch?'/api/pitch/'.length:'/api/shadow/'.length)),pitch);
        if(!samples)throw new RequestError(404,pitch?'没有这篇的语调数据。':'没有这篇的原声波形。');
        res.writeHead(200,{'Content-Type':'application/octet-stream','Content-Length':samples.length,
          'Cache-Control':publicMode?'public, max-age=3600':'private, no-store'});
        return res.end(req.method==='HEAD'?undefined:samples);
      }
      if (pathname === '/api/library' || pathname.startsWith('/api/library/')) {
        allowMethod(req, res, ['GET', 'HEAD']);
        const catalog = await library(privateLibrary);
        if (pathname === '/api/library') {
          const view = new URLSearchParams(req.url.split('?')[1] || '').get('view');
          const data = view === 'summary' ? catalog.summary : view === 'study' ? catalog.study :
            view === 'grading' ? catalog.grading : view === 'timing' ? catalog.timing :
            view === 'corpus' ? catalog.corpus : catalog.lessons;
          return await sendCatalogJson(req, res, data, publicMode);
        }
        const lesson = catalog.byId.get(pathname.slice('/api/library/'.length));
        if (!lesson) throw new RequestError(404, '找不到这个题组。');
        return await sendCatalogJson(req, res, lesson, publicMode);
      }
      if (pathname === '/api/explain') {
        allowMethod(req, res, ['POST']);
        const expectedOrigin = privateLibrary ? 'http://' + req.headers.host : publicOrigin;
        if (!expectedOrigin || req.headers.origin !== expectedOrigin) {
          throw new RequestError(403, '请从本站页面发起讲题。公开部署需要配置 HTTPS 网站来源。');
        }
        if (phone && !pairing.aiInfo().pairedAi) {
          throw new RequestError(403,'请先在电脑的手机连接设置中允许本次 AI 讲题。局域网 HTTP 下只在电脑上填写 API 密钥。');
        }
        const data = await readRequest(req);
        if (res.destroyed) return;
        const client = new AbortController();
        const cancel = () => { if (!res.writableEnded) client.abort(); };
        res.once('close', cancel);
        try {
          const grant = phone ? pairing.phoneExplanation(req,data) : null;
          let lessons, paper;
          if (Object.hasOwn(data,'paperId')) {
            if (typeof data.paperId !== 'string' || !/^cet[46]-\d{4}-\d{2}-[123]$/.test(data.paperId)) {
              throw new RequestError(404,'没有找到这份试卷。');
            }
            paper = (await readPaper('/api/papers/' + data.paperId,!privateLibrary))?.data;
            if (!paper) throw new RequestError(404,'没有找到这份试卷。');
          } else {
            ({lessons} = await library(privateLibrary));
          }
          if (client.signal.aborted || res.destroyed) return;
          const signal = grant ? AbortSignal.any([client.signal,grant.signal]) : client.signal;
          let info;
          const text = await explain(grant?.payload ?? data, lessons, signal, grant?.beforeSend, paper, meta => { info=meta; });
          if (!res.destroyed) return json(req, res, 200, { text, ...info });
          return;
        } finally {
          res.off('close', cancel);
        }
      }
      allowMethod(req, res, ['GET', 'HEAD']);
      const target = pathname === '/' ? '/index.html' : pathname;
      // 只对本地英文校对的专用 Worker 开放 WebAssembly。主窗口和其他脚本仍不能 eval。
      if(target==='/vendor/harper-worker.mjs'){
        res.setHeader('Content-Security-Policy',
          "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; worker-src 'none'; frame-ancestors 'none'; base-uri 'none'");
      }
      // 上游 PDF.js 许可文件没有扩展名，仅放行这一份已核对的文本。
      const mime = /^\/atlas\/(?:[0-9]|[1-6]\d|7[0-2])\.atlas$/.test(target) ? 'application/octet-stream'
        : target==='/vendor/pdfjs/LICENSE'?'text/plain; charset=utf-8':types.get(path.extname(target).toLowerCase());
      if (!mime) throw new RequestError(404, '找不到这个文件。');
      const staticName = target==='/vendor/harper.wasm'?target+'.gz':target;
      const namespace = target.split('/')[1].toLowerCase();
      const privateAsset = namespace === 'private-content';
      if (privateAsset && !privateLibrary) throw new RequestError(404, '找不到这个文件。');
      let asset;
      if (privateAsset || namespace === 'content') {
        asset = (await library(privateLibrary)).assets.get(target);
      } else {
        const retained=previous(staticName,staticName===target?req.url:req.url.replace(target,staticName));
        if(retained){
          const {asset,digest}=await retained;
          return await serveFile(req,res,asset,mime,phone,digest);
        }
        asset = await existingFileUnder(path.join(root, 'public'), staticName.slice(1).split('/'));
      }
      if (!asset) throw new RequestError(404, '找不到这个文件。');
      await serveFile(req, res, asset, mime, privateAsset || phone, publishedDigest('public'+staticName,asset));
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy();
      if (error instanceof RequestError) return json(req, res, error.status, { error: error.message });
      return json(req, res, 500, { error: '本站暂时无法处理请求，请稍后重试。' });
    }
  };
  const pairing = shared ? null : createPairing((req,res)=>handle(req,res,true), {port:pairPort});
  const server = createServer({ requestTimeout:60000, headersTimeout:15000 }, (req,res)=>handle(req,res,false));
  if (pairing) server.once('close',()=>{ pairing.stop().catch(()=>{}); });
  return server;
}

function openBrowser(url) {
  if (process.platform !== 'win32') return;
  const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], {
    detached: true, windowsHide: true, stdio: 'ignore'
  });
  child.on('error', () => console.log('请在浏览器打开 ' + url));
  child.unref();
}

async function run() {
  const host = process.env.HOST || '127.0.0.1';
  const port = Number(process.env.PORT || 18778);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 应为 1 到 65535 的整数。');
  const server = createListeningServer({ host, publicMode: process.env.LISTEN_MODE === 'public', publicOrigin: process.env.SITE_ORIGIN || '',
    pairPort:Number(process.env.PAIR_PORT || 18779) });
  const url = 'http://' + (host.includes(':') ? '[' + host + ']' : host) + ':' + port + '/';
  const show = process.argv.includes('--open') && loopback(host);
  server.on('error', async error => {
    if (error.code === 'EADDRINUSE' && show) {
      try {
        const result = await fetch(url, { method: 'HEAD', redirect: 'error', signal: AbortSignal.timeout(1200) });
        if (result.headers.get('x-listening-desk') === '1') return openBrowser(url);
      } catch { /* Another application may own this port. */ }
    }
    console.error(error.code === 'EADDRINUSE' ? '端口 ' + port + ' 已被占用，可通过 PORT 选择其他端口。' : '服务启动失败，请检查监听地址和系统权限。');
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    console.log('听力网站已启动 ' + url);
    if (show) openBrowser(url);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  run().catch(error => { console.error(error.message); process.exitCode = 1; });
}
