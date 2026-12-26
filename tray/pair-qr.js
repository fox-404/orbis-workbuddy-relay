'use strict';
/**
 * 固定站一次性配对二维码生成器（不换站、不改 sharecode）。
 *
 * 用法：node tray/pair-qr.js
 *
 * 为什么需要它：`orbis pair` 拒绝在已有常驻 Host 的状态目录开窗（同 hostId 会在 Relay 上互踢）。
 * 本脚本写 `~/.orbis/pairing.window` 暂停 launcher 自动拉起 Host，短暂停掉常驻 Host 开配对窗口，
 * 扫完（或窗口过期）后清除标记，launcher 立即以 `--codex` 自动恢复 Host 并读取新设备 pskRoot。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const HOME_ORBIS = path.join(os.homedir(), '.orbis');
const FLAG = path.join(HOME_ORBIS, 'pairing.window');
const DEVICES_FILE = path.join(HOME_ORBIS, 'devices.json');
const PAYLOAD_FILE = path.join(HOME_ORBIS, 'pending-pairing.json');
const QR_PNG = path.join(HOME_ORBIS, 'pairing-qr.png');
const QR_LOG = path.join(HOME_ORBIS, 'pair-qr.log');
const ORBIS_ROOT = path.resolve(__dirname, '..', '..', 'Orbis');
const HOST_SCRIPT = path.join(ORBIS_ROOT, 'packages', 'host', 'dist', 'cli.js');
const CONFIG = JSON.parse(fs.readFileSync(path.join(HOME_ORBIS, 'config.json'), 'utf8'));
const SHARE_CODE = CONFIG.shareCode || 'B3PFOZ6IUG';
const MAX_WAIT_MS = 310_000; // 与 300s 配对窗口一致，超时后自动恢复常驻 Host

function log(message) {
  const line = `[${new Date().toISOString()}] ${message}\n`;
  fs.appendFileSync(QR_LOG, line);
  process.stdout.write(line);
}

function deviceIds() {
  try {
    const state = JSON.parse(fs.readFileSync(DEVICES_FILE, 'utf8'));
    return new Set((state.devices || []).map((d) => d.deviceId));
  } catch {
    return new Set();
  }
}

function cleanup() {
  try { fs.unlinkSync(FLAG); } catch {}
}

async function main() {
  if (fs.existsSync(FLAG)) throw new Error('已有配对窗口在进行中，请勿重复启动');
  if (!fs.existsSync(HOST_SCRIPT)) throw new Error(`找不到 Host 入口：${HOST_SCRIPT}`);

  const before = deviceIds();
  fs.writeFileSync(FLAG, String(process.pid));
  log(`pairing window start, shareCode=${SHARE_CODE}, existing devices=${[...before].join(',')}`);

  // 停掉常驻 Host（launcher 因 FLAG 存在不会立即拉回）
  try {
    const lb = JSON.parse(fs.readFileSync(path.join(HOME_ORBIS, 'loopback.json'), 'utf8'));
    if (lb.pid && lb.pid !== process.pid) {
      try { process.kill(lb.pid, 'SIGTERM'); log(`暂停常驻 Host pid=${lb.pid}`); } catch {}
    }
  } catch {}

  await new Promise((r) => setTimeout(r, 800));

  const pair = spawn(process.execPath, [HOST_SCRIPT, 'pair', '--print-payload'], {
    cwd: ORBIS_ROOT,
    env: { ...process.env, ORBIS_SHARE_CODE: SHARE_CODE, ORBIS_DISABLE_UPDATE_CHECK: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });

  pair.stderr.on('data', (d) => log(`[pair] ${d.toString().trim()}`));

  let payloadText = '';
  let payloadReady = false;
  const payloadPromise = new Promise((resolve, reject) => {
    pair.stdout.on('data', (chunk) => {
      payloadText += chunk.toString();
      const line = payloadText.split(/\r?\n/).find((l) => l.trim().startsWith('{'));
      if (line && !payloadReady) {
        payloadReady = true;
        resolve(line.trim());
      }
    });
    pair.on('error', reject);
    pair.on('exit', (code) => {
      if (!payloadReady) reject(new Error(`pair 进程提前退出 code=${code}`));
      else resolve(payloadText.split(/\r?\n/).find((l) => l.trim().startsWith('{'))?.trim());
    });
  });

  const payload = await payloadPromise;
  fs.writeFileSync(PAYLOAD_FILE, payload);
  log(`PAYLOAD ${payload}`);

  try {
    const mod = require(path.join(ORBIS_ROOT, 'node_modules', 'qrcode'));
    const QRCode = mod.default || mod;
    await QRCode.toFile(QR_PNG, payload, { width: 480, margin: 2, errorCorrectionLevel: 'M' });
    log(`QR_PNG ${QR_PNG}`);
  } catch (e) {
    log(`QR PNG 生成失败（不影响用 PAYLOAD 文本配对）：${e.message}`);
  }

  // 等待 App 扫码完成配对（devices.json 出现新设备），或窗口过期
  const started = Date.now();
  let paired = false;
  let exitCode = null;
  pair.on('exit', (code) => { exitCode = code; });

  while (Date.now() - started < MAX_WAIT_MS && exitCode === null) {
    const now = deviceIds();
    const added = [...now].filter((id) => !before.has(id));
    if (added.length) {
      paired = true;
      log(`PAIRED deviceId=${added.join(',')}`);
      break;
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  if (exitCode === null && !paired) {
    log('等待超时，关闭配对窗口');
    try { pair.kill('SIGTERM'); } catch {}
  }
  cleanup();
  log(`pairing window end, paired=${paired}, exitCode=${exitCode}；launcher 将自动恢复常驻 Host`);
}

main().catch((e) => {
  cleanup();
  log(`ERROR ${e.message}`);
  process.exitCode = 1;
});
