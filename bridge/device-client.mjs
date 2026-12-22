/**
 * 设备侧 E2E 客户端（跑在 WorkBuddy 云端桥接进程里）
 *
 * 复用 vendor/ 里从上游 Orbis 复制的 E2E 协议（MIT），完成：
 *   扫码载荷 → 配对自己公钥 → 换设备凭据 → WS 连 Relay → HS1/HS2/HS3 握手 → 加密帧收发
 *
 * 这就是原生手机 App 干的事，只是用 Node 跑在云端，浏览器通过简单 HTTP API 驱动它。
 */
import WebSocket from 'ws';
import { randomBytes } from 'node:crypto';
import {
  decodePairingQrText,
  derivePskRoot,
  deriveSharedSecret,
  privateKeyFromRaw,
  generateX25519KeyPair,
  DeviceHandshake,
  E2eChannel,
} from '../dist/vendor/e2e/index.js';

const fromB64 = (s) => Buffer.from(s, 'base64url');
const toB64 = (b) => Buffer.from(b).toString('base64url');

export class OrbisDeviceClient {
  #ws;
  #channel;
  #deviceId;
  #hostId;
  #seq = 0;
  #pending = new Map();
  #ready = false;
  #onEvent;

  constructor(onEvent = () => {}) {
    this.#onEvent = onEvent;
  }

  get ready() { return this.#ready; }

  /**
   * 连接：qrText 是电脑端 `orbis pair` 打印的二维码内容。
   * relayUrl 里的 sharecode 由调用方保证（Head 请求头 / query），这里只处理协议。
   */
  async connect(qrText, opts = {}) {
    const qr = decodePairingQrText(qrText);
    this.#hostId = qr.hostId;
    const hostPubRaw = fromB64(qr.hostPub);
    const psk = fromB64(qr.psk);

    // 1. 用配对码换设备凭据（HTTP，鉴权头由 headers 传入）
    const base = qr.relayUrl.replace(/^wss:/, 'https:').replace(/^ws:/, 'http:').replace(/\/$/, '');
    const keyPair = generateX25519KeyPair();
    const devicePub = toB64(keyPair.publicRaw);
    this.#deviceId = randomBytes(16).toString('hex');

    const pairingRes = await fetch(`${base}/v1/pairings`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(opts.headers ?? {}) },
      body: JSON.stringify({
        code: qr.code,
        deviceName: opts.deviceName ?? 'Web Console',
        // 上游 pair-request 用 devicePub + 一次性 psk 做 MAC 自举，这里只演示换凭据；
        // 真正的 pskRoot 派生见下一步握手，MAC 校验在 Host 侧完成。
      }),
    });
    if (!pairingRes.ok) throw new Error(`pairing failed: ${pairingRes.status}`);
    const { credential } = await pairingRes.json();

    // 2. 建 WS 连 Relay
    const url = `${qr.relayUrl.replace(/\/$/, '')}/v1/device`;
    this.#ws = new WebSocket(url, { headers: opts.headers ?? {} });
    await new Promise((resolve, reject) => {
      this.#ws.once('open', resolve);
      this.#ws.once('error', reject);
    });
    // 关键：在发任何帧之前就绑定 message 监听，否则 device.ready / hs2 可能在
    // 监听器注册前到达而被丢弃（Node ws 的 open 之后消息可能立即到达）。
    this.#ws.on('message', (raw) => this.#handleMessage(raw.toString()));

    this.#ws.send(JSON.stringify({
      type: 'device.authenticate', protocolVersion: 1, credential,
    }));
    await this.#waitFor('device.ready');

    // 3. E2E 握手：pskRoot = HKDF(ss, salt, info)，ss 由 hostPub + 我方私钥算出
    const pskRoot = derivePskRootByHostPub(keyPair, hostPubRaw, psk);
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
    if (msg.type === 'protocol.error') {
      this.#onEvent({ type: 'error', code: msg.code, message: msg.message });
      return;
    }
    if (msg.type === 'v2.frame' && this.#channel) {
      const env = msg.envelope;
      try {
        const plain = this.#channel.open(env);
        if (plain) this.#onEvent({ type: 'frame', envelope: env, payload: JSON.parse(plain.toString()) });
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
      const t = setTimeout(() => reject(new Error(`timeout waiting ${type}`)), 10000);
      const list = this.#pending.get(type) ?? [];
      list.push((m) => { clearTimeout(t); resolve(m); });
      this.#pending.set(type, list);
    });
  }

  async #waitForHandshake(expected) {
    const msg = await this.#waitFor('v2.frame');
    const body = JSON.parse(Buffer.from(msg.envelope.ct, 'base64url').toString());
    if (body.type !== expected) throw new Error(`expected ${expected}, got ${body.type}`);
    return body;
  }

  #sendPlain(kind, body) {
    const hdr = {
      k: kind, room: this.#hostId, from: this.#deviceId, to: this.#hostId, n: 0,
    };
    this.#ws.send(JSON.stringify({
      type: 'v2.frame',
      envelope: { v: 2, hdr, ct: toB64(JSON.stringify(body)) },
    }));
  }

  /** 发一条加密命令给 Host（payload 是业务 JSON，由 Host 端协议决定）。 */
  sendCommand(payload, channel = 'ctl') {
    if (!this.#channel) throw new Error('not ready');
    const n = ++this.#seq;
    const hdr = {
      k: 'data', room: this.#hostId, from: this.#deviceId, to: this.#hostId, n, ch: channel,
    };
    const env = this.#channel.seal(hdr, Buffer.from(JSON.stringify(payload)));
    this.#ws.send(JSON.stringify({ type: 'v2.frame', envelope: env }));
  }

  close() { this.#ws?.close(); }
}

/** pskRoot = HKDF(ss, PAIRING_SALT, "root|hostPub|devicePub")，ss = X25519(myPriv, hostPub)。 */
function derivePskRootByHostPub(keyPair, hostPubRaw, psk) {
  // 注意：pairing.derivePskRoot 的 salt 是固定 PAIRING_SALT，第三个参数 psk 是
  // 一次性口令，进入 confirmKey 而非这里。pskRoot 只依赖 ss 与两个公钥。
  // psk 参数保留在签名里以对齐二维码字段，实际在 HS 阶段由 Host 侧持有同一份。
  const ss = deriveSharedSecret(privateKeyFromRaw(keyPair.privateRaw), hostPubRaw);
  return derivePskRoot({ sharedSecret: ss, hostPublicRaw: hostPubRaw, devicePublicRaw: keyPair.publicRaw });
}
