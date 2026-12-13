import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { isIPv4 } from 'node:net';
import { createServer } from 'node:http';
import { RequestError, tutorSettings } from './tutor.mjs';

const TICKET_TTL = 5 * 60 * 1000;
const SESSION_TTL = 12 * 60 * 60 * 1000;
export const AI_LIMIT = 20;
const newSecret = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest();
const validSecret = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const matches = (value, expected) => validSecret(value) && expected && timingSafeEqual(digest(value), expected);
const cookieName = 'listening_desk_phone';

function privateIP(address) {
  if (!isIPv4(address)) return false;
  const [a,b] = address.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

function availableAddresses() {
  const result = [];
  const seen = new Set();
  for (const [name, items] of Object.entries(networkInterfaces())) {
    for (const item of items ?? []) {
      if (item.internal || !privateIP(item.address) || seen.has(item.address)) continue;
      seen.add(item.address);
      result.push({ name, address: item.address, netmask: item.netmask });
    }
  }
  const priority = row => /vmware|hyper-v|vethernet|virtual|vbox|docker|wsl|vpn|tap|tun/i.test(row.name) ? 2
    : /wi-?fi|wireless|wlan|无线|ethernet|以太网|^eth|^en/i.test(row.name) ? 0 : 1;
  return result.sort((a,b) => priority(a)-priority(b) || a.name.localeCompare(b.name));
}

function sameSubnet(address, selected) {
  address = address.replace(/^::ffff:/i, '');
  if (!privateIP(address) || !isIPv4(selected.netmask)) return false;
  const bytes = address.split('.').map(Number);
  const bound = selected.address.split('.').map(Number);
  return selected.netmask.split('.').map(Number).every((mask, i) => (bytes[i]&mask) === (bound[i]&mask));
}

export function forwardedRequest(req) {
  return Object.keys(req.headers).some(name => name.startsWith('x-forwarded-') ||
    ['forwarded', 'via', 'x-real-ip', 'cf-connecting-ip'].includes(name));
}

export function createPairing(onPhoneRequest, { port = 18779 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('PAIR_PORT 需要使用有效的本地端口。');
  let state;
  let pending = Promise.resolve();
  // Serialise starts, stops and expiry. Only a single, explicitly selected interface may listen.
  function exclusive(work) {
    const result = pending.then(work);
    pending = result.catch(() => {});
    return result;
  }
  function info() {
    const ips = availableAddresses().map(({name, address}) => ({name, address}));
    const now = Date.now();
    const usableTicket = state?.ticket && state.ticketUntil > now;
    return {
      addresses: ips, active: Boolean(state), address: state?.adapter.address ?? null, port: state?.port ?? null,
      url: usableTicket ? state.origin + '/pair#' + state.ticket : null,
      expiresAt: usableTicket ? state.ticketUntil : null, paired: Boolean(state?.sessionDigest && state.sessionUntil > now),
      sessionExpiresAt: state?.sessionDigest && state.sessionUntil > now ? state.sessionUntil : null,
      ...aiInfo()
    };
  }
  async function close() {
    const old = state;
    state = undefined;
    if (!old) return;
    clearTimeout(old.timer);
    old.ai?.cancel.abort();
    old.ai = null;
    old.ticket = old.sessionDigest = null;
    const done = new Promise(resolve => old.server.close(resolve));
    old.server.closeAllConnections();
    await done;
  }
  function expiry(current, deadline) {
    clearTimeout(current.timer);
    current.deadline = deadline;
    current.timer = setTimeout(() => {
      exclusive(async () => {
        if (state === current && state.deadline === deadline) await close();
      });
    }, Math.max(1,deadline-Date.now()));
    current.timer.unref();
  }
  async function start(address) {
    return exclusive(async () => {
      const known = availableAddresses();
      const adapter = address === undefined ? known[0] : known.find(row => row.address === address);
      if (!adapter) throw new RequestError(400, '请选择电脑当前使用的局域网地址，并确认电脑已连接网络。');
      await close();
      const server = createServer({ requestTimeout: 30000, headersTimeout: 12000 }, onPhoneRequest);
      try {
        await new Promise((resolve,reject) => {
          server.once('error', reject);
          server.listen(port, adapter.address, () => { server.off('error', reject); resolve(); });
        });
      } catch (error) {
        throw new RequestError(503, error.code === 'EADDRINUSE' ? '手机连接端口已被占用。请关闭另一份听页，或设置 PAIR_PORT 后重启。'
          : '无法打开所选局域网地址，请检查网卡并重新选择。');
      }
      const boundPort = server.address().port;
      state = { server, adapter, port: boundPort, origin: 'http://' + adapter.address + ':' + boundPort,
        ticket: newSecret(), ticketUntil: Date.now()+TICKET_TTL, sessionDigest: null, sessionUntil: 0, timer: null,
        ai:null, aiUsed:0 };
      expiry(state, state.ticketUntil);
      return info();
    });
  }
  async function stop() {
    return exclusive(async () => { await close(); return info(); });
  }
  function networkOK(req) {
    return Boolean(state && req.socket.localAddress === state.adapter.address && req.socket.localPort === state.port
      && req.headers.host === state.adapter.address + ':' + state.port && !forwardedRequest(req)
      && sameSubnet(req.socket.remoteAddress || '', state.adapter) && Date.now() < state.deadline);
  }
  function sessionOK(req) {
    if (!state?.sessionDigest || Date.now() >= state.sessionUntil) return false;
    const pair = (req.headers.cookie || '').split(';').map(v=>v.trim()).find(v=>v.startsWith(cookieName+'='));
    return matches(pair?.slice(cookieName.length+1), state.sessionDigest);
  }
  function claim(req, res, token) {
    if (!state || !networkOK(req) || req.headers.origin !== state.origin || !state.ticket
      || Date.now() >= state.ticketUntil || !matches(token,digest(state.ticket))) {
      throw new RequestError(403, '配对链接无效、已使用或已到期。请在电脑上重新获取链接。');
    }
    // Consume the one-time ticket before issuing the browser-only session.
    state.ticket = null;
    const session = newSecret();
    state.sessionDigest = digest(session);
    state.sessionUntil = Date.now()+SESSION_TTL;
    expiry(state,state.sessionUntil);
    res.setHeader('Set-Cookie', cookieName+'='+session+'; HttpOnly; SameSite=Strict; Path=/; Max-Age='+Math.floor(SESSION_TTL/1000));
    return { paired:true, sessionExpiresAt:state.sessionUntil };
  }
  function aiInfo() {
    const live = state && state.deadline>Date.now() ? state : null;
    return {
      pairedAi:Boolean(live?.ai), aiProvider:live?.ai?.settings.provider ?? null,
      aiModel:live?.ai?.settings.model ?? null, aiLimit:AI_LIMIT, aiRemaining:live ? AI_LIMIT-live.aiUsed : 0
    };
  }
  function authorizeAI(data) {
    if (!state || state.deadline<=Date.now()) throw new RequestError(409,'请先开启手机配对。');
    if (typeof data.enabled !== 'boolean') throw new RequestError(400,'请明确开启或关闭本次手机 AI 授权。');
    const settings = data.enabled ? tutorSettings(data) : null;
    state.ai?.cancel.abort();
    state.ai = settings ? {settings,cancel:new AbortController()} : null;
    return info();
  }
  function phoneExplanation(req, data) {
    const current = state, grant = current?.ai;
    if (!networkOK(req) || !sessionOK(req) || !grant) {
      throw new RequestError(403,'请在电脑的手机连接设置中允许本次 AI 讲题。');
    }
    const fields = Object.hasOwn(data,'paperId') ? ['paperId','part','number','selected','excerpts','draft','followup'] : ['lessonId','questionId','selected','followup'];
    if (Object.keys(data).some(k=>k!=='previous' && !fields.includes(k))) {
      throw new RequestError(400,'手机只发送本题的作答和提问。请在电脑上设置 API 密钥和模型。');
    }
    return {
      payload:{...data,...grant.settings}, signal:grant.cancel.signal,
      beforeSend:() => {
        if (state!==current || current.ai!==grant || current.deadline<=Date.now()) throw new RequestError(403,'本次手机 AI 授权已经结束。');
        if (current.aiUsed>=AI_LIMIT) throw new RequestError(429,'本次配对的 20 次 AI 讲题额度已用完。');
        current.aiUsed++;
      }
    };
  }
  return { info, start, stop, networkOK, sessionOK, claim, aiInfo, authorizeAI, phoneExplanation };
}
