/**
 * WorkBuddy 云端桥接服务
 *
 * 一端：用 OrbisDeviceClient 说完整 Orbis E2E 协议连 Relay（进而连电脑 Host / Codex）
 * 另一端：给手机浏览器提供简单 HTTP API（浏览器天然带 sharecode cookie，无需改造）
 *
 * 浏览器访问 https://域名/?sharecode=XXX 打开控制台，页面 JS 调 /api/* 即可。
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { OrbisDeviceClient } from './device-client.mjs';

const PORT = Number(process.env.PORT ?? 3000);
const __dirname = dirname(fileURLToPath(import.meta.url));

// 每个会话一个设备客户端（简化：单会话；生产应按用户隔离）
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

// 网关 sharecode 三种入口兜底：query / X-Share-Code 头 / __wb_rsc cookie。
const parseCookies = (header = '') => Object.fromEntries(
  String(header).split(';').map((s) => s.trim().split('='))
    .filter((p) => p.length === 2).map(([k, v]) => {
      try { return [k, decodeURIComponent(v)]; } catch { return [k, v]; }
    }),
);
const shareCodeOf = (req, url, bodyShareCode = '') => url.searchParams.get('sharecode')
  || req.headers['x-share-code'] || parseCookies(req.headers.cookie)['__wb_rsc']
  || bodyShareCode || '';

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://relay.invalid');
    const p = url.pathname;

    if (p === '/' || p === '/index.html') {
      const html = await readFile(join(__dirname, 'public', 'index.html'), 'utf8');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (p === '/api/health') return json(res, 200, { ok: true, connected: Boolean(client?.ready) });

    // 扫码配对：把电脑端 orbis pair 打印的二维码文本贴进来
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
      const shareCode = shareCodeOf(req, url, body.sharecode ?? '');
      // 控制台与云端 Relay 可能是两个不同的 WorkBuddy 应用（各自 sharecode 不互通）
      const relayCode = body.relayShareCode || process.env.ORBIS_RELAY_SHARE_CODE || shareCode;
      const headers = relayCode ? { 'X-Share-Code': relayCode } : {};
      await client.connect(body.qrText, { headers, deviceName: body.deviceName ?? 'WorkBuddy Web' });
      return json(res, 200, { connected: true, mode: 'paired' });
    }
    if (p === '/api/reconnect' && req.method === 'POST') {
      const body = await readBody(req);
      const shareCode = shareCodeOf(req, url, body.sharecode ?? '');
      const relayCode = body.relayShareCode || url.searchParams.get('relayShareCode')
        || process.env.ORBIS_RELAY_SHARE_CODE || shareCode;
      const headers = relayCode ? { 'X-Share-Code': relayCode } : {};
      events = [];
      client?.close();
      client = new OrbisDeviceClient((e) => {
        events.push({ ...e, ts: Date.now() });
        if (events.length > 500) events.shift();
      });
      await client.connectSaved({ headers });
      return json(res, 200, { connected: true, mode: 'reconnected' });
    }

    // 发命令给 Codex Host（payload 由 Host 业务协议决定，见 docs/COMMANDS.md）
    if (p === '/api/command' && req.method === 'POST') {
      if (!client?.ready) return json(res, 409, { error: 'not connected' });
      const body = await readBody(req);
      client.sendCommand(body.payload ?? body, body.channel ?? 'ctl');
      return json(res, 200, { ok: true });
    }

    // 拉取事件（Host 回来的文本、审批请求、Diff 等）
    if (p === '/api/events' && req.method === 'GET') {
      const since = Number(url.searchParams.get('since') ?? 0);
      return json(res, 200, { events: events.filter((e) => e.ts > since) });
    }

    return json(res, 404, { error: 'not_found' });
  } catch (e) {
    return json(res, 500, { error: e.message ?? 'internal_error' });
  }
});

server.listen(PORT, '0.0.0.0', () => console.log(`orbis-wb-bridge listening on ${PORT}`));
