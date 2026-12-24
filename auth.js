/**
 * 远程控制台认证与动态强密码
 *
 * 设计语义：
 *  - 密码由「配对成功」这一信任根事件生成，不在代码/配置文件里写死任何明文口令。
 *  - 首次配对前无密码；首次配对成功后生成第一个强密码。
 *  - 该密码同时用作「控制台登录密码」与「下一次设备配对的配对密码」。
 *  - 每次通过控制台重新配对，都会轮换出新密码并作废旧会话（旧密码立即失效）。
 *  - 状态保存在进程内存，与 relay/cloud.js 的内存态一致：沙箱重启后需重新配对设定新密码。
 */
import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';

const COOKIE_NAME = 'orbis_session';
const SESSION_TTL_SEC = 7 * 24 * 3600;
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz';
const PASSWORD_LEN = 16;

let current = null; // { salt, hash, version }
let sessionSecret = randomBytes(32).toString('hex');
let version = 0;

const hashPassword = (password, salt) => scryptSync(password, salt, 32).toString('hex');

/** 展示时 4-4-4-4 分组；校验时忽略连字符/空格与大小写差异。 */
export const normalizePassword = (value) =>
  String(value ?? '').replace(/[\s-]+/g, '').trim().toUpperCase();

const equalHex = (a, b) => {
  const ba = Buffer.from(String(a), 'hex');
  const bb = Buffer.from(String(b), 'hex');
  return ba.length === bb.length && ba.length > 0 && timingSafeEqual(ba, bb);
};

export function hasPassword() { return current !== null; }

export function verifyPassword(input) {
  if (!current) return false;
  const norm = normalizePassword(input);
  if (!norm) return false;
  return equalHex(hashPassword(norm, current.salt), current.hash);
}

/** 生成并激活一个新的强随机密码；返回便于抄写/复制的分组明文。 */
export function rotatePassword() {
  const bytes = randomBytes(PASSWORD_LEN * 2);
  let raw = '';
  for (let i = 0; i < PASSWORD_LEN * 2 && raw.length < PASSWORD_LEN; i++) {
    // 拒绝模偏差，保证字符集均匀
    if (bytes[i] < 256 - (256 % ALPHABET.length)) raw += ALPHABET[bytes[i] % ALPHABET.length];
  }
  while (raw.length < PASSWORD_LEN) {
    raw += ALPHABET[randomBytes(1)[0] % ALPHABET.length];
  }
  const password = raw.toUpperCase();
  const salt = randomBytes(16).toString('hex');
  version += 1;
  sessionSecret = randomBytes(32).toString('hex'); // 轮换后旧会话 cookie 全部失效
  current = { salt, hash: hashPassword(password, salt), version };
  return password.match(/.{1,4}/g).join('-');
}

const sign = (exp, ver) =>
  createHmac('sha256', sessionSecret).update(`orbis:${ver}:${exp}`).digest('hex');

export function issueSessionCookie(req) {
  const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_SEC;
  const ver = current?.version ?? 0;
  const value = `${exp}.${ver}.${sign(exp, ver)}`;
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted ? '; Secure' : '';
  return `${COOKIE_NAME}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_TTL_SEC}${secure}`;
}

export function clearSessionCookie(req) {
  const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket?.encrypted ? '; Secure' : '';
  return `${COOKIE_NAME}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`;
}

export function verifySessionCookie(cookieHeader = '') {
  if (!current) return false;
  const m = String(cookieHeader).split(';').map((s) => s.trim())
    .find((s) => s.startsWith(`${COOKIE_NAME}=`));
  if (!m) return false;
  const parts = m.slice(COOKIE_NAME.length + 1).split('.');
  if (parts.length !== 3) return false;
  const [expStr, verStr, sig] = parts;
  const exp = Number(expStr), ver = Number(verStr);
  if (!Number.isSafeInteger(exp) || exp < Math.floor(Date.now() / 1000) || ver !== current.version) return false;
  return equalHex(sign(exp, ver), sig);
}
