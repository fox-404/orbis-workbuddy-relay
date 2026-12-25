/**
 * 设备侧 E2E 客户端（临时网页测试用）
 *
 * 复用 vendor/ 里从上游 Orbis 复制的 E2E 协议（MIT），完整走一遍手机 App 的流程：
 *   二维码 → /v1/pairings 换凭据 → WS /v1/device → device.authenticate
 *   → pair-request / pair-accept 帧 → HS1/HS2/HS3 握手 → E2eChannel 加密收发
 *
 * 云端只做纯中转，不解密；E2E 全部在本机测试客户端里完成。
 */
import WebSocket from 'ws';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  decodePairingQrText,
  createDevicePairingSession,
  verifyPairAccept,
  buildPairEnvelope,
  readPairEnvelope,
  generateX25519KeyPair,
  DeviceHandshake,
  E2eChannel,
} from '../lib/vendor/e2e/index.js';
import { EnvelopeReassembler } from '../lib/vendor/protocol/piece.js';

const fromB64 = (s) => Buffer.from(s, 'base64url');
const toB64 = (b) => Buffer.from(b).toString('base64url');
const STATE_FILE = process.env.ORBIS_WEB_STATE_FILE || join(homedir(), '.orbis', 'web-test-client.json');
let memoryState = null;

export class OrbisDeviceClient {
  #ws;
  #channel;
  #deviceId;
  #hostId;
  #seq = 0;
  #pending = new Map();
  #ready = false;
  #onEvent;
  #saveState;
  #reassembler = new EnvelopeReassembler();

  constructor(onEvent = () => {}) {
    this.#onEvent = onEvent;
  }

  get ready() { return this.#ready; }

  async connect(qrText, opts = {}) {
    const qr = decodePairingQrText(qrText);
    this.#hostId = qr.hostId;
    const hostPubRaw = fromB64(qr.hostPub);
    const psk = fromB64(qr.psk);
    const keyPair = generateX25519KeyPair();

    // 单应用合并部署时，可选把设备侧请求指向进程内 Relay（ws://127.0.0.1:PORT），
    // 避免经过网关自环与跨应用 sharecode 不一致的问题。
    const relayWs = (opts.relayBase ?? qr.relayUrl).replace(/\/$/, '');
    // 1. 用配对码换管道凭据
    const base = relayWs.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:');
    const headers = { ...(opts.headers ?? {}) };
    // 二维码 v2 的 shareCode 是 WorkBuddy 站点网关凭证，自动注入所有 Relay 请求。
    if (qr.shareCode && !headers['X-Share-Code']) headers['X-Share-Code'] = qr.shareCode;
    const pairingRes = await fetch(`${base}/v1/pairings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({
        code: qr.code,
        deviceName: opts.deviceName ?? 'Web Test',
        ...(opts.pairingPassword ? { pairingPassword: opts.pairingPassword } : {}),
      }),
    });
    if (!pairingRes.ok) throw new Error(`pairing failed: ${pairingRes.status}`);
    // deviceId 由 Relay 签发，配对帧的 hdr.from 必须与之一致，否则 Host 的回帧路由不到本连接。
    const { credential, deviceId } = await pairingRes.json();
    this.#deviceId = deviceId;

    // 2. 连 Relay 的 /v1/device，先绑定监听再发帧
    const url = `${relayWs}/v1/device`;
    this.#ws = new WebSocket(url, { headers });
    await new Promise((resolve, reject) => {
      this.#ws.once('open', resolve);
      this.#ws.once('error', reject);
      this.#ws.once('unexpected-response', (_, r) => reject(new Error(`WS HTTP ${r.statusCode}`)));
    });
    this.#ws.on('message', (raw) => this.#handleMessage(raw.toString()));

    this.#ws.send(JSON.stringify({ type: 'device.authenticate', protocolVersion: 1, credential }));
    await this.#waitFor('device.ready');

    // 3. 配对帧：算 pskRoot + pair-request，发给 Host，等 pair-accept
    const session = createDevicePairingSession({
      hostPublicRaw: hostPubRaw, psk, deviceId, deviceKeyPair: keyPair,
    });
    const pairReq = buildPairEnvelope({
      room: this.#hostId, from: deviceId, to: this.#hostId, body: session.request,
    });
    this.#ws.send(JSON.stringify({ type: 'v2.frame', protocolVersion: 19, envelope: pairReq }));
    const acceptEnvelope = await this.#waitForPairFrame();
    const acceptBody = readPairEnvelope(acceptEnvelope);
    if (acceptBody.type !== 'pair-accept') throw new Error(`expected pair-accept, got ${acceptBody.type}`);
    verifyPairAccept(session, acceptBody);
    this.#onEvent({ type: 'paired', deviceId, hostId: this.#hostId });

    // 配对成功后 pair 进程会立即退出；保存凭据供常驻 Host 启动后重连握手。
    this.#saveState = {
      relayUrl: qr.relayUrl, hostId: this.#hostId, deviceId, credential,
      pskRoot: toB64(session.pskRoot),
      shareCode: qr.shareCode ?? headers['X-Share-Code'] ?? null,
    };
    memoryState = this.#saveState;
    try {
      await mkdir(dirname(STATE_FILE), { recursive: true });
      await writeFile(STATE_FILE, JSON.stringify(this.#saveState, null, 2));
    } catch (e) {
      console.warn('[orbis] state file not writable, keeping in memory:', e.message);
    }

    // 4. 连接握手 HS1 → HS2 → HS3
    await this.#handshake(session.pskRoot);
  }

  /** 用已保存的配对凭据重连常驻 Host，走 device.authenticate + HS1/2/3。 */
  async connectSaved(opts = {}) {
    let state = memoryState;
    if (!state) {
      try { state = JSON.parse(await readFile(STATE_FILE, 'utf8')); memoryState = state; }
      catch { throw new Error('no saved pairing state; please pair first'); }
    }
    this.#hostId = state.hostId;
    this.#deviceId = state.deviceId;
    const headers = { ...(opts.headers ?? {}) };
    if (state.shareCode && !headers['X-Share-Code']) headers['X-Share-Code'] = state.shareCode;
    const relayWs = (opts.relayBase ?? state.relayUrl).replace(/\/$/, '');
    const url = `${relayWs}/v1/device`;
    this.#ws = new WebSocket(url, { headers });
    await new Promise((resolve, reject) => {
      this.#ws.once('open', resolve);
      this.#ws.once('error', reject);
      this.#ws.once('unexpected-response', (_, r) => reject(new Error(`WS HTTP ${r.statusCode}`)));
    });
    this.#ws.on('message', (raw) => this.#handleMessage(raw.toString()));
    this.#ws.send(JSON.stringify({ type: 'device.authenticate', protocolVersion: 19, credential: state.credential }));
    await this.#waitFor('device.ready');
    await this.#handshake(fromB64(state.pskRoot));
  }

  async #handshake(pskRoot) {
    const handshake = new DeviceHandshake(pskRoot);
    const hs1 = handshake.start();
    this.#sendPlain('hs', hs1);
    const hs2 = await this.#waitForHandshake('hs2');
    const hs3 = handshake.accept(hs2);
    this.#sendPlain('hs', hs3);
    this.#channel = new E2eChannel({ keys: handshake.keys, role: 'device' });
    this.#ready = true;
    this.#onEvent({ type: 'ready', hostId: this.#hostId, deviceId: this.#deviceId });
  }

  #handleMessage(text) {
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (process.env.ORBIS_TRACE) {
      console.error('[trace recv]', msg.type, msg.envelope?.hdr?.k, msg.envelope?.hdr?.from, '->', msg.envelope?.hdr?.to, msg.code ?? '');
    }
    if (msg.type === 'protocol.error') {
      this.#onEvent({ type: 'error', code: msg.code, message: msg.message });
    }
    if (msg.type === 'v2.frame' && this.#channel) {
      // 先重组 piece 分片帧（切成小片的已封信封），非片帧原样返回。
      const env = this.#reassembler.accept(msg.envelope);
      if (!env) return;
      // ping 帧是保活载荷，不是 JSON 业务命令，忽略即可。
      if (env.hdr?.k === 'ping') return;
      try {
        const plain = this.#channel.open(env);
        if (plain) {
          let payload;
          try { payload = JSON.parse(plain.toString()); } catch { payload = { raw: plain.toString('hex').slice(0, 64) }; }
          this.#onEvent({ type: 'frame', envelope: env, payload });
        }
      } catch (e) {
        this.#onEvent({ type: 'error', code: 'decrypt_failed', message: e.message });
      }
    }
    const resolvers = this.#pending.get(msg.type);
    if (resolvers?.length) {
      this.#pending.delete(msg.type);
      resolvers.forEach((r) => r(msg));
    }
  }

  #waitFor(type) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting ${type}`)), 15000);
      const list = this.#pending.get(type) ?? [];
      list.push((m) => { clearTimeout(t); resolve(m); });
      this.#pending.set(type, list);
    });
  }

  /** 只消费指定 kind 的 v2.frame，忽略旧连接残留的其它帧。 */
  #waitForFrame(kind) {
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting ${kind} frame`)), 15000);
      const onRaw = (text) => {
        let msg;
        try { msg = JSON.parse(text); } catch { return; }
        if (msg.type !== 'v2.frame' || msg.envelope?.hdr?.k !== kind) return;
        clearTimeout(t);
        this.#ws.off('message', onRaw);
        resolve(msg.envelope);
      };
      this.#ws.on('message', (raw) => onRaw(raw.toString()));
    });
  }

  async #waitForPairFrame() {
    return this.#waitForFrame('pair');
  }

  async #waitForHandshake(expected) {
    const env = await this.#waitForFrame('hs');
    const body = JSON.parse(Buffer.from(env.ct, 'base64url').toString());
    if (body.type !== expected) throw new Error(`expected ${expected}, got ${body.type}`);
    return body;
  }

  #sendPlain(kind, body) {
    const hdr = { k: kind, room: this.#hostId, from: this.#deviceId, to: this.#hostId, n: 0 };
    this.#ws.send(JSON.stringify({
      type: 'v2.frame', protocolVersion: 19,
      envelope: { v: 2, hdr, ct: toB64(JSON.stringify(body)) },
    }));
  }

  sendCommand(payload, channel = 'ctl') {
    if (!this.#channel) throw new Error('not ready');
    const n = ++this.#seq;
    const hdr = { k: 'data', room: this.#hostId, from: this.#deviceId, to: this.#hostId, n, ch: channel };
    const env = this.#channel.seal(hdr, Buffer.from(JSON.stringify(payload)));
    this.#ws.send(JSON.stringify({ type: 'v2.frame', protocolVersion: 19, envelope: env }));
  }

  close() { this.#ws?.close(); }
}
