/**
 * Orbis Relay 裁剪版 —— WorkBuddy 云服务部署版
 *
 * 保留上游 @orbis/relay 的核心职责：
 *   1. HTTP 配对端点：/v1/pairing-codes、/v1/pairings
 *   2. WS 端点：/v1/runtime（Host）、/v1/device（手机/Web 控制台）
 *   3. v2.frame 按 hdr.to 在 Host 与设备间转发，Relay 零知识（不看 ct 明文）
 *
 * 裁掉在 Serverless 沙箱跑不了/不需要的：SQLite 遥测、APNs、MCP 隧道、STUN、文件下载托管。
 *
 * 鉴权：WorkBuddy 站点反代层处理 sharecode（query / X-Share-Code 头 / cookie），
 *      本服务不重复实现，只需保证路由与 WS 升级正常。
 *
 * 持久化：配对码与设备凭据优先写 WorkBuddy 云数据库（见 cloud.js）；
 *      未配置云数据库时降级为内存态（重启需重新配对，见 README）。
 */
import { createServer } from 'node:http';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { WebSocketServer, WebSocket } from 'ws';
import { createStateStore } from './cloud.js';

const PORT = Number(process.env.PORT ?? 3000);
const PAIRING_TTL_MS = Number(process.env.ORBIS_PAIRING_TTL_MS ?? 1_800_000);
const RUNTIME_CREDENTIAL = process.env.ORBIS_RUNTIME_CREDENTIAL ?? 'orbis-wb-relay-credential';
const ADMIN_TOKEN = process.env.ORBIS_ADMIN_TOKEN ?? '';
const DIALOG_CACHE_TTL_MS = Number(process.env.ORBIS_DIALOG_CACHE_TTL_MS ?? 7 * 24 * 3600 * 1000);
const DIALOG_CACHE_MAX_BYTES = Number(process.env.ORBIS_DIALOG_CACHE_MAX_BYTES ?? 512 * 1024);

const sha256 = (s) => createHash('sha256').update(s).digest();
const hex = (s) => sha256(s).toString('hex');
const dialogCacheKey = (hostId) => hex(`orbis-dialog-cache-v1:${hostId}`);
const safeEqual = (a, b) => {
  const ba = Buffer.from(String(a)), bb = Buffer.from(String(b));
  return ba.length === bb.length && timingSafeEqual(ba, bb);
};

const store = await createStateStore();
await store.init();

const json = (res, status, body) => {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(text);
};
const readJson = (req) => new Promise((resolve, reject) => {
  let raw = '';
  req.on('data', (c) => { raw += c; if (raw.length > 1_000_000) reject(new Error('too large')); });
  req.on('end', () => { try { resolve(raw ? JSON.parse(raw) : {}); } catch (e) { reject(e); } });
  req.on('error', reject);
});

const pairingCodes = new Map();   // codeHash -> { hostId, expiresAt }
const devicesByCredential = new Map(); // credHash -> { deviceId, hostId, name }
const runtimes = new Map();       // hostId -> WebSocket
const deviceSockets = new Set();  // WebSocket

// 启动时先清理过期配对码，再从持久层恢复配对码与设备
// 避免云库过期行残留导致 /v1/diag 的 pairingCodes 与持久层行数不一致
await store.pruneExpiredPairingCodes();
for (const row of await store.loadPairingCodes()) {
  pairingCodes.set(row.code_hash, { hostId: row.host_id, expiresAt: row.expires_at });
}
for (const row of await store.loadDevices()) {
  devicesByCredential.set(row.cred_hash, { deviceId: row.device_id, hostId: row.host_id, name: row.name });
}

const PROTOCOL_VERSION = 19;
const send = (ws, obj) => {
  if (ws?.readyState === WebSocket.OPEN) {
    // v2.frame 在协议里是 strict schema，必须带 protocolVersion，否则 Host 静默丢帧。
    const frame = obj.type === 'v2.frame' ? { ...obj, protocolVersion: PROTOCOL_VERSION } : obj;
    ws.send(JSON.stringify(frame));
  }
};

const broadcastHostPresence = (msg) => {
  for (const s of deviceSockets) send(s, msg);
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://relay.invalid');
    const p = url.pathname;

    if (p === '/' && req.method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      return res.end('<!doctype html><meta charset="utf-8"><title>Orbis WorkBuddy Relay</title>'
        + '<body style="font:14px/1.7 system-ui;margin:40px;color:#223">'
        + '<h2>Orbis WorkBuddy Relay · 在线</h2>'
        + '<p>纯加密帧中转站（零知识，不解密）。手机端请使用 Orbis App 或本机网页控制台连接，'
        + '本机 Host 由托盘后台常驻。</p>'
        + `<p>protocolVersion: 19 · hosts: ${runtimes.size} · devices: ${deviceSockets.size}</p>`
        + '<p><a href="/v1/diag">/v1/diag</a></p></body>');
    }

    if (p === '/healthz' && req.method === 'GET') {
      return json(res, 200, { status: 'ok', hosts: runtimes.size, devices: deviceSockets.size });
    }

    // 站点可用性探针：与网关 sharecode 鉴权一起调用，确认是真 Relay 而非平台网关兜底页。
    if (p === '/v1/diag' && req.method === 'GET') {
      const cache = await store.loadDialogCache(dialogCacheKey('host'));
      return json(res, 200, {
        status: 'ok',
        service: 'orbis-workbuddy-relay',
        protocolVersion: 19,
        hosts: runtimes.size,
        devices: deviceSockets.size,
        pairingCodes: pairingCodes.size,
        storeMode: store.mode,
        dialogCache: cache ? { bytes: cache.blob.length, updatedAt: cache.updated_at, encrypted: true } : null,
        time: new Date().toISOString(),
      });
    }

    // 应用层加密的对话快照：云端只存/取密文 blob，不解密、不持密钥。
    // 写入仅限本机 Host 凭证；读取凭已配对设备的凭据（或 Host 凭证）定位同一 host 的快照。
    if (p === '/v1/dialog-cache' && req.method === 'PUT') {
      const bearer = req.headers['x-orbis-credential'];
      const isHost = Boolean(bearer && RUNTIME_CREDENTIAL && safeEqual(bearer, RUNTIME_CREDENTIAL))
        || Boolean(ADMIN_TOKEN && bearer && safeEqual(bearer, ADMIN_TOKEN));
      if (!isHost) return json(res, 401, { error: 'unauthorized' });
      const body = await readJson(req);
      if (typeof body.blob !== 'string' || body.blob.length === 0) {
        return json(res, 400, { error: 'invalid_request' });
      }
      if (Buffer.byteLength(body.blob, 'utf8') > DIALOG_CACHE_MAX_BYTES) {
        return json(res, 413, { error: 'blob_too_large' });
      }
      const row = {
        cache_key: dialogCacheKey('host'),
        blob: body.blob,
        updated_at: Date.now(),
        expires_at: Date.now() + DIALOG_CACHE_TTL_MS,
      };
      await store.saveDialogCache(row);
      return json(res, 200, { ok: true, cacheKey: row.cache_key, bytes: Buffer.byteLength(body.blob, 'utf8'), expiresAt: row.expires_at });
    }

    if (p === '/v1/dialog-cache' && req.method === 'GET') {
      const bearer = req.headers['x-orbis-credential'];
      const isHost = Boolean(bearer && RUNTIME_CREDENTIAL && safeEqual(bearer, RUNTIME_CREDENTIAL));
      const cred = bearer ? await resolveDevice(bearer) : null;
      if (!isHost && !cred) return json(res, 401, { error: 'unauthorized' });
      const hostId = cred?.hostId || 'host';
      let row = await store.loadDialogCache(dialogCacheKey(hostId));
      if (!row && hostId !== 'host') row = await store.loadDialogCache(dialogCacheKey('host'));
      if (!row || row.expires_at < Date.now()) return json(res, 404, { error: 'cache_miss' });
      return json(res, 200, { cacheKey: row.cache_key, blob: row.blob, updatedAt: row.updated_at, expiresAt: row.expires_at });
    }

    // Host 申请一个配对码
    // 注意：WorkBuddy 网关会覆写 Authorization 头，所以凭证必须走自定义头 X-Orbis-Credential；
    // 本地直连时仍兼容 Authorization: Bearer。
    if (p === '/v1/pairing-codes' && req.method === 'POST') {
      const auth = req.headers.authorization;
      const bearer = req.headers['x-orbis-credential']
        ?? (auth?.startsWith('Bearer ') ? auth.slice(7) : undefined);
      const hostId = bearer && RUNTIME_CREDENTIAL && safeEqual(bearer, RUNTIME_CREDENTIAL)
        ? 'host' : undefined;
      if (!hostId && !(ADMIN_TOKEN && bearer && safeEqual(bearer, ADMIN_TOKEN))) {
        return json(res, 401, { error: 'unauthorized' });
      }
      const now = Date.now();
      for (const [k, v] of pairingCodes) if (v.expiresAt <= now) pairingCodes.delete(k);
      // 与内存 Map 同步清理云库中的过期配对码，保持 /v1/diag 与持久层一致
      await store.pruneExpiredPairingCodes(now);
      if (pairingCodes.size >= 10_000) return json(res, 429, { error: 'too_many_requests' });
      const code = randomBytes(6).toString('base64url').toUpperCase();
      const row = { code_hash: hex(code), host_id: hostId ?? '', expires_at: now + PAIRING_TTL_MS };
      pairingCodes.set(row.code_hash, { hostId: row.host_id, expiresAt: row.expires_at });
      await store.savePairingCode(row);
      return json(res, 201, { code, expiresInMs: PAIRING_TTL_MS });
    }

    // 手机/Web 控制台用配对码换设备凭据
    if (p === '/v1/pairings' && req.method === 'POST') {
      const body = await readJson(req);
      if (typeof body.code !== 'string' || typeof body.deviceName !== 'string' || !body.deviceName.trim()) {
        return json(res, 400, { error: 'invalid_request' });
      }
      const hash = hex(body.code);
      const pairing = pairingCodes.get(hash);
      pairingCodes.delete(hash);
      if (!pairing || pairing.expiresAt < Date.now()) return json(res, 401, { error: 'invalid_pairing_code' });
      await store.deletePairingCode(hash);
      const deviceId = randomBytes(16).toString('hex');
      const credential = randomBytes(32).toString('base64url');
      const row = {
        cred_hash: hex(credential), device_id: deviceId,
        host_id: pairing.hostId || null, name: body.deviceName.trim().slice(0, 128),
      };
      devicesByCredential.set(row.cred_hash, { deviceId, hostId: row.host_id, name: row.name });
      await store.saveDevice(row);
      return json(res, 201, { deviceId, credential });
    }

    return json(res, 404, { error: 'not_found' });
  } catch (e) {
    return json(res, 500, { error: 'internal_error' });
  }
});

// ---- WebSocket ----
const runtimeWss = new WebSocketServer({ noServer: true });
const deviceWss = new WebSocketServer({ noServer: true });

server.on('upgrade', (req, socket, head) => {
  const p = new URL(req.url ?? '/', 'http://relay.invalid').pathname;
  const wss = p === '/v1/runtime' ? runtimeWss : p === '/v1/device' ? deviceWss : undefined;
  if (!wss) { socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n'); socket.destroy(); return; }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

// Host 连接
runtimeWss.on('connection', (ws) => {
  let hostId;
  const heartbeat = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.ping(); }, 25_000);
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: 'protocol.error', code: 'invalid_message' }); }
    if (!hostId) {
      if (msg.type !== 'runtime.authenticate') return send(ws, { type: 'protocol.error', code: 'unauthorized' });
      if (!RUNTIME_CREDENTIAL || !safeEqual(msg.credential ?? '', RUNTIME_CREDENTIAL)) {
        return send(ws, { type: 'protocol.error', code: 'unauthorized' });
      }
      hostId = msg.runtime?.runtimeId ?? 'host';
      const prev = runtimes.get(hostId);
      if (prev && prev !== ws) prev.close(4001, 'replaced');
      runtimes.set(hostId, ws);
      send(ws, { type: 'runtime.ready', protocolVersion: PROTOCOL_VERSION, runtimeId: hostId });
      broadcastHostPresence({ type: 'host.online', hostId });
      return;
    }
    if (msg.type === 'v2.frame') {
      const target = [...deviceSockets].find((s) => s.deviceId === msg.envelope?.hdr?.to);
      if (!target) return send(ws, { type: 'protocol.error', code: 'device_offline', targetDeviceId: msg.envelope?.hdr?.to });
      return send(target, msg);
    }
  });
  ws.on('close', () => {
    clearInterval(heartbeat);
    if (hostId && runtimes.get(hostId) === ws) {
      runtimes.delete(hostId);
      broadcastHostPresence({ type: 'host.offline', hostId });
    }
  });
});

/** 凭据 Lookup：内存未命中时从云数据库补齐，避免数据库更新后运行中的 Relay 不认新设备。 */
async function resolveDevice(credential) {
  const hash = hex(credential ?? '');
  let cred = devicesByCredential.get(hash);
  if (!cred && store.mode === 'cloud') {
    try {
      for (const row of await store.loadDevices()) {
        devicesByCredential.set(row.cred_hash, { deviceId: row.device_id, hostId: row.host_id, name: row.name });
      }
      cred = devicesByCredential.get(hash);
    } catch {}
  }
  return cred;
}

// 手机 / Web 控制台连接
deviceWss.on('connection', (ws) => {
  let device;
  const heartbeat = setInterval(() => { if (ws.readyState === WebSocket.OPEN) ws.ping(); }, 25_000);
  ws.on('message', async (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return send(ws, { type: 'protocol.error', code: 'invalid_message' }); }
    if (!device) {
      if (msg.type !== 'device.authenticate') return send(ws, { type: 'protocol.error', code: 'unauthorized' });
      const cred = await resolveDevice(msg.credential);
      if (!cred) return send(ws, { type: 'protocol.error', code: 'unauthorized' });
      device = cred;
      ws.deviceId = cred.deviceId;
      for (const s of deviceSockets) if (s.deviceId === cred.deviceId) { deviceSockets.delete(s); s.close(4001, 'replaced'); }
      deviceSockets.add(ws);
      return send(ws, {
        type: 'device.ready', protocolVersion: PROTOCOL_VERSION,
        deviceId: cred.deviceId, notificationEpoch: null, runtimes: [], agents: null,
      });
    }
    if (msg.type === 'v2.frame') {
      const host = runtimes.get(msg.envelope?.hdr?.to);
      if (!host) return send(ws, { type: 'protocol.error', code: 'runtime_offline' });
      return send(host, msg);
    }
  });
  ws.on('close', () => { clearInterval(heartbeat); deviceSockets.delete(ws); });
});

server.listen(PORT, '0.0.0.0', () => console.log(`orbis-relay-workbuddy listening on ${PORT}`));

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => server.close(() => process.exit(0)));
}
