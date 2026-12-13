import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const brotli = promisify(brotliCompress);
const gz = promisify(gzip);
const representations = new WeakMap();
const staticFiles = new Map();

export function encodingFor(header, length, formats=['br','gzip']) {
  const weights = new Map();
  for (const item of (header || '').toLowerCase().split(',')) {
    const [name, ...parameters] = item.split(';').map(part=>part.trim());
    if (!name) continue;
    const q = parameters.find(p => p.startsWith('q='));
    const weight = q ? Number(q.slice(2)) : 1;
    weights.set(name, Number.isFinite(weight) && weight >= 0 && weight <= 1 ? weight : 0);
  }
  const identity = weights.get('identity') ?? (weights.get('*') === 0 ? 0 : 1);
  if (length < 1024 && identity > 0) return 'identity';
  const supported = formats.map(name => ({name, weight: weights.get(name) ?? weights.get('*') ?? 0}));
  const best = supported.reduce((a,b)=>a.weight>=b.weight?a:b);
  if (best.weight > 0 && best.weight >= (weights.get('identity') ?? 0)) return best.name;
  return identity > 0 ? 'identity' : null;
}

// Cache only completed or in-progress encodings of this immutable catalog snapshot.
export async function sendCatalogJson(req, res, data, published = false) {
  let entry = representations.get(data);
  if (!entry) {
    const bytes = Buffer.from(JSON.stringify(data));
    entry = { versions: new Map([['identity', bytes]]), etag: weakTag(bytes) };
    representations.set(data, entry);
  }
  // 仅不可变发布包可在浏览器端复用。配对、个人内容和密钥从不进入公开缓存。
  return sendEncoded(req, res, entry.versions, 'application/json; charset=utf-8',
    published ? 'private, no-cache' : 'private, no-store', published ? entry.etag : null);
}
const weakTag = bytes => 'W/"'+createHash('sha256').update(bytes).digest('base64url')+'"';

// 只缓存站点自己的静态文件；私人题面、AI 请求、配对响应都不进入此表。
export async function sendStaticText(req, res, asset, mime, cacheControl='no-cache') {
  let entry = staticFiles.get(asset.file);
  if (!entry || entry.version !== asset.version) {
    const loaded = readFile(asset.file).then(bytes => ({
      etag: weakTag(bytes),
      versions: new Map([['identity',bytes]])
    }));
    entry = { version: asset.version, loaded };
    staticFiles.set(asset.file,entry);
    loaded.catch(() => { if (staticFiles.get(asset.file) === entry) staticFiles.delete(asset.file); });
  }
  const {etag, versions} = await entry.loaded;
  return sendEncoded(req,res,versions,mime,cacheControl,etag);
}

export function notModified(req,tag) {
  const weak=value=>value.trim().replace(/^W\//,'');
  return req.headers['if-none-match']?.split(',').some(item=>item.trim()==='*'||weak(item)===weak(tag));
}

async function sendEncoded(req, res, versions, mime, cacheControl, etag) {
  const original = versions.get('identity');
  const encoding = encodingFor(req.headers['accept-encoding'], original.length);
  const headers = {'Content-Type': mime, 'Cache-Control': cacheControl, 'Vary': 'Accept-Encoding'};
  if (!encoding) {
    res.writeHead(406, {...headers, 'Content-Length': 0});
    return res.end();
  }
  if (etag) {
    res.setHeader('ETag', etag);
    if (notModified(req,etag)) {
      res.writeHead(304, {'Vary':'Accept-Encoding','Cache-Control':cacheControl});
      return res.end();
    }
  }
  if (!versions.has(encoding)) {
    const compressed = encoding === 'br' ? brotli(original, {params: {[constants.BROTLI_PARAM_QUALITY]: 4}}) : gz(original, {level: 4});
    versions.set(encoding, compressed.catch(error => { versions.delete(encoding); throw error; }));
  }
  const bytes = await versions.get(encoding);
  if (res.destroyed) return;
  if (encoding !== 'identity') headers['Content-Encoding'] = encoding;
  res.writeHead(200, {...headers, 'Content-Length': bytes.length});
  res.end(req.method === 'HEAD' ? undefined : bytes);
}
