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
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { attachRelay } from './relay/server.js';
import { OrbisDeviceClient } from './bridge/device-client.mjs';

const PORT = Number(process.env.PORT ?? 3000);
const __dirname = dirname(fileURLToPath(import.meta.url));
const LOCAL_RELAY = `ws://127.0.0.1:${PORT}`;

let client = null;
let events = [];

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 2_000_000) reject(new Error('too large')); });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch { reject(new Error('bad json')); } });
  req.on('error', reject);
});

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://relay.invalid');
    const p = url.pathname;
    // Relay 路由由 attachRelay 注册的监听器处理，这里只处理控制台。
    if (p === '/healthz' || p.startsWith('/v1/')) return;

    if (p === '/' || p === '/index.html') {
      const html = await readFile(join(__dirname, 'bridge', 'public', 'index.html'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (p === '/api/health') return json(res, 200, {
      ok: true, connected: Boolean(client?.ready), relay: 'merged',
    });

    if (p === '/api/connect' && req.method === 'POST') {
      const body = await readBody(req);
      if (typeof body.qrText !== 'string' || !body.qrText.trim()) {
        return json(res, 400, { error: 'qrText required' });
      }
      events = [];
      client?.close();
      client = new OrbisDeviceClient((e) => {
        events.push({ ...e, ts: Date.now() });
        if (events.length > 500) events.shift();
      });
      await client.connect(body.qrText, {
        relayBase: LOCAL_RELAY, deviceName: body.deviceName ?? 'WorkBuddy Web',
      });
      return json(res, 200, { connected: true, mode: 'paired' });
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
