/**
 * Orbis × WorkBuddy 单应用合并入口
 *
 * 一个 WorkBuddy 应用 = 一个域名 + 一个 sharecode，同时提供：
 *  - 电脑端 Host 接入：/v1/pairing-codes、/v1/runtime（WS）
 *  - 手机原生 App 接入：/v1/pairings、/v1/device（WS）
 *  - 手机 Web 控制台：/ 与 /api/*
 *
 * 控制台的设备侧客户端直连本进程内 Relay（ws://127.0.0.1:PORT），
 * 不经过网关自环，因此不存在「控制台与 Relay sharecode 不一致」的问题。
 *
 * 安全分层：sharecode（网关）→ 动态强密码（登录 + 配对）→ E2E 加密通道。
 * 首次配对无需密码，配对成功后生成强密码；此后每次配对校验当前密码并轮换新密码。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { attachRelay } from './relay/server.js';
const require = createRequire(import.meta.url);
const DialogCache = require('./tray/dialog-cache.js');
import { OrbisDeviceClient } from './bridge/device-client.mjs';
import {
  hasPassword, verifyPassword, rotatePassword,
  issueSessionCookie, clearSessionCookie, verifySessionCookie,
} from './auth.js';

const PORT = Number(process.env.PORT ?? 3000);
const __dirname = dirname(fileURLToPath(import.meta.url));
const LOCAL_RELAY = `ws://127.0.0.1:${PORT}`;

let client = null;
let events = [];
const loginFailures = new Map(); // ip -> { count, until }

const json = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 2_000_000) reject(new Error('too large')); });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('bad json')); } });
  req.on('error', reject);
});
const clientIp = (req) => String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || 'local';

function checkLoginThrottle(req) {
  const rec = loginFailures.get(clientIp(req));
  if (rec && rec.until > Date.now()) return false;
  if (rec && rec.until <= Date.now()) loginFailures.delete(clientIp(req));
  return true;
}
function noteLoginFailure(req) {
  const ip = clientIp(req);
  const rec = loginFailures.get(ip) ?? { count: 0, until: 0 };
  rec.count += 1;
  if (rec.count >= 5) { rec.until = Date.now() + 30_000; rec.count = 0; }
  loginFailures.set(ip, rec);
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://relay.invalid');
    const p = url.pathname;
    // Relay 路由由 attachRelay 注册的监听器处理，这里只处理控制台。
    if (p === '/healthz' || p.startsWith('/v1/')) return;

    const authed = verifySessionCookie(req.headers.cookie) || !hasPassword();

    // 登录态查询与登录/登出无需已登录
    if (p === '/api/session' && req.method === 'GET') {
      return json(res, 200, {
        authenticated: authed,
        hasPassword: hasPassword(),
        connected: Boolean(client?.ready),
      });
    }

    if (p === '/api/login' && req.method === 'POST') {
      if (!hasPassword()) return json(res, 200, { ok: true, hasPassword: false });
      if (!checkLoginThrottle(req)) return json(res, 429, { error: 'too_many_attempts' });
      const body = await readBody(req);
      if (!verifyPassword(body.password ?? '')) {
        noteLoginFailure(req);
        return json(res, 401, { error: 'invalid_password' });
      }
      loginFailures.delete(clientIp(req));
      return json(res, 200, { ok: true, hasPassword: true }, { 'set-cookie': issueSessionCookie(req) });
    }

    if (p === '/api/logout' && req.method === 'POST') {
      return json(res, 200, { ok: true }, { 'set-cookie': clearSessionCookie(req) });
    }

    // 其余控制台路由一律需要登录会话
    if (!authed) {
      if (p === '/' || p === '/index.html') {
        const html = await readFile(join(__dirname, 'bridge', 'public', 'index.html'), 'utf8');
        res.writeHead(401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(html);
      }
      return json(res, 401, { error: 'login_required', hasPassword: hasPassword() });
    }

    if (p === '/' || p === '/index.html') {
      const html = await readFile(join(__dirname, 'bridge', 'public', 'index.html'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end(html);
    }

    if (p === '/api/health') return json(res, 200, {
      ok: true, connected: Boolean(client?.ready), relay: 'merged', hasPassword: hasPassword(),
    });

    if (p === '/api/connect' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.qrText !== 'string' || !body.qrText.trim()) {
        return json(res, 400, { error: 'qrText required' });
      }
      if (hasPassword() && !verifyPassword(body.pairingPassword ?? '')) {
        noteLoginFailure(req);
        return json(res, 401, { error: 'invalid_pairing_password' });
      }
      events = [];
      client?.close();
      client = new OrbisDeviceClient((e) => {
        events.push({ ...e, ts: Date.now() });
        if (events.length > 500) events.shift();
      });
      await client.connect(body.qrText, {
        relayBase: LOCAL_RELAY,
        deviceName: body.deviceName ?? 'WorkBuddy Web',
        pairingPassword: body.pairingPassword,
      });
      // 配对成功即轮换强密码：它成为新的登录密码与下一次配对密码
      const newPassword = rotatePassword();
      return json(res, 200, {
        connected: true, mode: 'paired', password: newPassword,
      }, { 'set-cookie': issueSessionCookie(req) });
    }

    if (p === '/api/reconnect' && req.method === 'POST') {
      events = [];
      client?.close();
      client = new OrbisDeviceClient((e) => {
        events.push({ ...e, ts: Date.now() });
        if (events.length > 500) events.shift();
      });
      await client.connectSaved({ relayBase: LOCAL_RELAY });
      return json(res, 200, { connected: true, mode: 'reconnected' });
    }

    if (p === '/api/command' && req.method === 'POST') {
      if (!client?.ready) return json(res, 409, { error: 'not connected' });
      const body = await readBody(req);
      client.sendCommand(body.payload ?? body, body.channel ?? 'ctl');
      return json(res, 200, { ok: true });
    }

    if (p === '/api/events' && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') ?? 0);
      return json(res, 200, { events: events.filter((e) => e.ts > since) });
    }

    // 云端加密对话快照：先读密文再在本机用 pskRoot 派生密钥解密，实现冷启动秒开。
    if (p === '/api/dialog-cache' && req.method === 'GET') {
      try {
        const snapshot = await DialogCache.read();
        return json(res, 200, { ok: true, encryptedAtRest: true, snapshot });
      } catch (e) {
        return json(res, 404, { ok: false, error: e.message });
      }
    }

    return json(res, 404, { error: 'not_found' });
  } catch (e) {
    return json(res, 500, { error: e.message ?? 'internal_error' });
  }
});

attachRelay(server);
server.listen(PORT, '0.0.0.0', () => console.log(`orbis-workbuddy merged app listening on ${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
