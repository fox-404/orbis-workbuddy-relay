/**
 * 对话快照缓存同步器（应用层 E2E）
 *
 * 目的：把最近 Codex 会话目录与消息摘要加密后存到 WorkBuddy 云站的数据库，
 *      让手机/Web 端重连或 Host 冷启动时先读缓存秒开，再叠加实时事件。
 *
 * 加密边界：密钥由本机 ~/.orbis/web-test-client.json 的 pskRoot 经 HKDF-SHA256 派生，
 *          只存在于本机两端；云站仅存 AES-256-GCM 密文 blob，不解密、不持密钥。
 *
 * 用法：node tray/dialog-cache.js sync | read
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { promisify } = require('node:util');
const { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } = require('node:crypto');

const HOME_ORBIS = path.join(os.homedir(), '.orbis');
const STATE_FILE = path.join(HOME_ORBIS, 'web-test-client.json');
const CONFIG_FILE = path.join(HOME_ORBIS, 'config.json');
const CODEX_SESSIONS = path.join(os.homedir(), '.codex', 'sessions');
const RELAY_HTTP = 'https://orbis-workbuddy-relay.app.workbuddy.host';
const SHARE_CODE = 'B3PFOZ6IUG';
const CACHE_SALT = 'orbis-wb-dialog-cache-v1';
const CACHE_INFO = 'dialog-snapshot-aes-256-gcm';
const MAX_SNAPSHOT_BYTES = 180 * 1024;
const MAX_SESSIONS = 12;
const MAX_MESSAGES_PER_SESSION = 8;
const MAX_TEXT_CHARS = 360;

function readJsonSafe(file, fallback = {}) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

/** 从 pskRoot 派生快照专用对称密钥；pskRoot 绝不上云。 */
function deriveKey(pskRoot) {
  const ikm = Buffer.from(pskRoot, 'base64url');
  if (ikm.length < 16) throw new Error('invalid pskRoot');
  return Buffer.from(hkdfSync('sha256', ikm, Buffer.from(CACHE_SALT), Buffer.from(CACHE_INFO), 32));
}

function encrypt(plainObj, key) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify(plainObj), 'utf8');
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]).toString('base64url');
}

function decrypt(blob, key) {
  const raw = Buffer.from(blob, 'base64url');
  if (raw.length < 29) throw new Error('blob too short');
  const iv = raw.subarray(0, 12);
  const tag = raw.subarray(12, 28);
  const ct = raw.subarray(28);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return JSON.parse(Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8'));
}

function textFromContent(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((p) => (typeof p === 'string' ? p : p?.text ?? '')).filter(Boolean).join(' ');
}

function extractMessage(rec) {
  const p = rec?.payload;
  if (!p || typeof p !== 'object') return null;
  if (rec.type === 'event_msg') {
    if (p.type === 'user_message' && (p.message || p.text)) {
      return { role: 'user', text: textFromContent(p.message ?? p.text) };
    }
    if (p.type === 'agent_message' && (p.message || p.text)) {
      return { role: 'assistant', text: textFromContent(p.message ?? p.text) };
    }
  } else if (rec.type === 'response_item' && p.type === 'message' && p.role) {
    const text = textFromContent(p.content);
    if (text) return { role: p.role === 'user' ? 'user' : 'assistant', text };
  }
  return null;
}

function collectSession(file) {
  const st = fs.statSync(file);
  const size = Math.min(st.size, 96 * 1024);
  const fd = fs.openSync(file, 'r');
  let buf;
  try {
    buf = Buffer.alloc(size);
    fs.readSync(fd, buf, 0, size, Math.max(0, st.size - size));
  } finally {
    fs.closeSync(fd);
  }
  const lines = buf.toString('utf8').split(/\r?\n/).filter(Boolean);
  let meta = null;
  if (lines.length && lines[0].length < 32 * 1024) {
    try {
      const first = JSON.parse(lines[0]);
      if (first.type === 'session_meta') {
        meta = { id: first.payload?.id ?? null, cwd: first.payload?.cwd ?? null, createdAt: first.payload?.timestamp ?? null };
      }
    } catch {}
  }
  const messages = [];
  for (const line of lines) {
    if (line.length > 64 * 1024) continue;
    try {
      const m = extractMessage(JSON.parse(line));
      if (m && m.text.trim()) messages.push({ role: m.role, text: m.text.trim().slice(0, MAX_TEXT_CHARS) });
    } catch {}
  }
  return {
    sessionId: meta?.id ?? path.basename(file, '.jsonl'),
    cwd: meta?.cwd ?? null,
    updatedAt: st.mtimeMs,
    messages: messages.slice(-MAX_MESSAGES_PER_SESSION),
  };
}

function walkJsonl(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const stack = [dir];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const full = path.join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile() && e.name.endsWith('.jsonl')) out.push(full);
    }
  }
  return out;
}

/** 读本机 Codex 会话，生成有上限的明文快照（只在本机内存里存在，不落明文文件）。 */
function buildSnapshot() {
  const files = walkJsonl(CODEX_SESSIONS)
    .map((f) => ({ f, m: fs.statSync(f).mtimeMs }))
    .sort((a, b) => b.m - a.m)
    .slice(0, MAX_SESSIONS);
  const sessions = [];
  let totalMessages = 0;
  for (const { f } of files) {
    try {
      const s = collectSession(f);
      if (!s.messages.length) continue;
      sessions.push(s);
      totalMessages += s.messages.length;
    } catch {}
    if (JSON.stringify(sessions).length > MAX_SNAPSHOT_BYTES) break;
  }
  return { v: 1, hostId: readJsonSafe(path.join(HOME_ORBIS, 'host.json')).hostId ?? 'host', generatedAt: Date.now(), sessions };
}

async function requestCache(method, body, credential, key) {
  const cfg = readJsonSafe(CONFIG_FILE);
  const base = (cfg.relayUrl ?? RELAY_HTTP).replace(/^wss:/, 'https:').replace(/^ws:/, 'http:').replace(/\/$/, '');
  const res = await fetch(`${base}/v1/dialog-cache`, {
    method,
    headers: {
      'content-type': 'application/json',
      'X-Share-Code': cfg.shareCode ?? SHARE_CODE,
      'X-Orbis-Credential': credential,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} dialog-cache ${res.status}: ${data.error ?? ''}`);
  if (method === 'GET') return decrypt(data.blob, key);
  return data;
}

async function sync() {
  const state = readJsonSafe(STATE_FILE);
  const cfg = readJsonSafe(CONFIG_FILE);
  if (!state.pskRoot) throw new Error('no pskRoot: pair first');
  const key = deriveKey(state.pskRoot);
  const snapshot = buildSnapshot();
  const blob = encrypt(snapshot, key);
  const res = await requestCache('PUT', { blob }, cfg.adminToken ?? cfg.runtimeCredential, key);
  const count = snapshot.sessions.reduce((n, s) => n + s.messages.length, 0);
  return { ok: true, bytes: res.bytes, sessions: snapshot.sessions.length, messages: count, updatedAt: Date.now() };
}

async function read() {
  const state = readJsonSafe(STATE_FILE);
  const cfg = readJsonSafe(CONFIG_FILE);
  if (!state.pskRoot) throw new Error('no pskRoot: pair first');
  const key = deriveKey(state.pskRoot);
  // 本机 Web 控制台由登录密码保护且持有 pskRoot，直接以本机 Host 凭证取密文再本机解密；
  // 手机端则用已配对设备凭据取同一份密文（云端按 hostId 定位）。
  return requestCache('GET', null, cfg.adminToken ?? cfg.runtimeCredential, key);
}

function snapshotMetrics() {
  const snapshot = buildSnapshot();
  return { sessions: snapshot.sessions.length, messages: snapshot.sessions.reduce((n, s) => n + s.messages.length, 0) };
}

module.exports = { sync, read, snapshotMetrics, deriveKey, encrypt, decrypt, buildSnapshot };

if (require.main === module) {
  const cmd = process.argv[2] ?? 'sync';
  (async () => {
    if (cmd === 'read') {
      const snap = await read();
      console.log(JSON.stringify({ generatedAt: snap.generatedAt, sessions: snap.sessions.length, first: snap.sessions[0] }, null, 2));
    } else if (cmd === 'metrics') {
      console.log(JSON.stringify(snapshotMetrics()));
    } else {
      console.log(JSON.stringify(await sync()));
    }
  })().catch((e) => { console.error(e.message); process.exit(1); });
}
