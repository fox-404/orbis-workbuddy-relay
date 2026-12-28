'use strict';
/**
 * Orbis Host 轻量后台启动器：单进程守护 Host + Win32 托盘/角标/状态面板。
 * 启动：node tray/launcher.js
 * 内存：启动器约 50~55 MB + Host 约 60~80 MB（无 Electron / WebView / Qt）
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const { Win32Tray, hideConsole } = require('./win32-ui');
const { ensureShortcuts, SHORTCUT_PATHS } = require('./make-shortcut');
const DialogCache = require('./dialog-cache');

const HOME_ORBIS = path.join(os.homedir(), '.orbis');
const HOST_LOG = path.join(HOME_ORBIS, 'host.log');
const DIAG_FILE = path.join(HOME_ORBIS, 'diagnostics.ndjson');
const LOCK_FILE = path.join(HOME_ORBIS, 'tray.lock');
const LOOPBACK_FILE = path.join(HOME_ORBIS, 'loopback.json');
const CONNECTIVITY_FILE = path.join(HOME_ORBIS, 'connectivity.json');
const CONNECTIVITY_LOG = path.join(HOME_ORBIS, 'connectivity.log');
const PAIRING_LINK_FILE = path.join(HOME_ORBIS, 'pairing-link.txt');
// 配对窗口期间暂停拉起常驻 Host，避免同 hostId 的两个 runtime 在 Relay 上互踢。
const PAIRING_FLAG = path.join(HOME_ORBIS, 'pairing.window');
// 双击快捷方式时若常驻已在运行，新实例通过此标记请求已有实例弹出状态面板。
const SHOW_PANEL_FLAG = path.join(HOME_ORBIS, 'show.panel');
const DEFAULT_ORBIS_ROOT = path.resolve(__dirname, '..', '..', 'Orbis');
// Codex Desktop 升级会更换 bin/<hash>/ 目录，硬编码版本路径会失效；启动时动态选最新的 codex.exe。
function detectCodexEntry() {
  try {
    const binDir = path.join(os.homedir(), 'AppData', 'Local', 'OpenAI', 'Codex', 'bin');
    const found = fs.readdirSync(binDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => path.join(binDir, d.name, 'codex.exe'))
      .filter((p) => fs.existsSync(p))
      .map((p) => ({ p, m: fs.statSync(p).mtimeMs }))
      .sort((a, b) => b.m - a.m);
    if (found.length) return found[0].p.replace(/\\/g, '/');
  } catch {}
  return '';
}
const DEFAULT_SHARE_CODE = 'B3PFOZ6IUG';
const DEFAULT_RELAY = 'wss://orbis-workbuddy-relay.app.workbuddy.host';

function readConfig() {
  try { return JSON.parse(fs.readFileSync(path.join(HOME_ORBIS, 'config.json'), 'utf8')); }
  catch { return {}; }
}
const LOCAL_CFG = readConfig();
const ORBIS_ROOT = process.env.ORBIS_ROOT || DEFAULT_ORBIS_ROOT;
const HOST_SCRIPT = process.env.ORBIS_HOST_SCRIPT || path.join(ORBIS_ROOT, 'packages', 'host', 'dist', 'cli.js');
const CODEX_ENTRY = process.env.ORBIS_CODEX_ENTRY || detectCodexEntry();
const SHARE_CODE = process.env.ORBIS_SHARE_CODE || LOCAL_CFG.shareCode || DEFAULT_SHARE_CODE;
const RELAY_URL = process.env.ORBIS_RELAY_URL || LOCAL_CFG.relayUrl || DEFAULT_RELAY;

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * pairing.window 记录配对窗口进程 PID；若该进程已被强杀/崩溃，标记会残留并导致
 * 常驻 Host 永久不再拉起。这里按 PID 存活校验并清理残留标记。
 */
function pairingWindowActive() {
  try {
    const pid = Number(fs.readFileSync(PAIRING_FLAG, 'utf8').trim());
    if (pid > 0 && isPidAlive(pid)) return true;
  } catch {}
  try { fs.unlinkSync(PAIRING_FLAG); } catch {}
  return false;
}

function acquireSingleInstance() {
  fs.mkdirSync(HOME_ORBIS, { recursive: true });
  if (fs.existsSync(LOCK_FILE)) {
    const old = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim());
    if (old && old !== process.pid && isPidAlive(old)) {
      // 双击快捷方式时给出可见反馈：请求已有实例展开状态面板，而不是静默退出。
      try { fs.writeFileSync(SHOW_PANEL_FLAG, String(Date.now())); } catch {}
      console.error(`[tray] 已有实例在运行 (PID ${old})，请求展开面板后退出`);
      process.exit(0);
    }
  }
  fs.writeFileSync(LOCK_FILE, String(process.pid));
}

function releaseSingleInstance() {
  try {
    if (fs.readFileSync(LOCK_FILE, 'utf8').trim() === String(process.pid)) fs.unlinkSync(LOCK_FILE);
  } catch {}
}

/**
 * 清理陈旧 Host 单实例锁：Orbis 用 loopback.json 的 pid 判断「本机是否已有 Host」，
 * 但 Windows 会复用已退出进程的 PID（例如复用给 Stretchly），导致新 Host 永远
 * 报「此状态目录已有正在运行的 Host」。只有 PID 存活且 loopback 端口仍可连接才算真活。
 */
function isLoopbackPortOpen(url) {
  return new Promise((resolve) => {
    try {
      const u = new URL(url);
      const net = require('net');
      const sock = net.connect({ host: u.hostname || '127.0.0.1', port: Number(u.port) });
      const done = (ok) => { sock.destroy(); resolve(ok); };
      sock.setTimeout(400, () => done(false));
      sock.once('connect', () => done(true));
      sock.once('error', () => done(false));
    } catch { resolve(false); }
  });
}

async function clearStaleLoopback() {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(LOOPBACK_FILE, 'utf8')); } catch { return; }
  const pid = Number(raw.pid);
  if (!pid || pid === process.pid) return;
  let alive = false;
  try { process.kill(pid, 0); alive = true; } catch {}
  if (!alive || !(await isLoopbackPortOpen(raw.url))) {
    try { fs.unlinkSync(LOOPBACK_FILE); } catch {}
    fs.appendFileSync(HOST_LOG, `[tray] 已清理陈旧 loopback.json 锁 (pid=${pid}, alive=${alive})\n`);
  }
}

function tailText(file, maxBytes = 8192) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const len = Math.min(size, maxBytes);
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, size - len);
      return buf.toString('utf8').split(/\r?\n/).slice(-16).join('\n');
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return '';
  }
}

function readStatus() {
  let state = 'offline';
  let badge = '';
  let connected = false;
  try {
    const lines = fs.readFileSync(DIAG_FILE, 'utf8').trim().split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const rec = JSON.parse(lines[i]);
      if (rec.category === 'transport' && rec.message) {
        const m = rec.message.toLowerCase();
        if (m.includes('connected')) { state = 'connected'; connected = true; }
        else if (m.includes('connecting') || m.includes('reconnecting')) state = 'reconnecting';
        else if (m.includes('disconnected')) state = 'offline';
        break;
      }
    }
  } catch {}

  const log = tailText(HOST_LOG, 32768);
  let hostId = '—';
  const hostMatch = log.match(/hostId[=:\s]+([0-9a-f-]{36})/i);
  if (hostMatch) hostId = hostMatch[1];
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(HOME_ORBIS, 'host.json'), 'utf8'));
    if (cfg.hostId) hostId = cfg.hostId;
  } catch {}

  let activated = 0, offline = 0;
  for (const line of log.split(/\r?\n/)) {
    if (line.includes('Codex 会话已激活')) activated++;
    if (line.includes('Codex 会话已下线')) offline++;
  }
  const activeSessions = Math.max(0, activated - offline);
  if (activeSessions > 0 && activeSessions <= 9) badge = String(activeSessions);

  const stateText = { connected: '已连接', reconnecting: '重连中', offline: '离线' }[state];
  return { state, badge, connected, hostId, activeSessions, stateText, log };
}

class Launcher {
  constructor() {
    this.child = null;
    this.guardPid = null;
    this.restartDelay = 2000;
    this.stopping = false;
    this.tray = new Win32Tray({
      title: 'Orbis Host · WorkBuddy 中继',
      onQuit: () => this.shutdown(),
      onCopy: () => this.startPairingLink(),
    });
  }

  start() {
    hideConsole();
    acquireSingleInstance();
    this.tray.start();
    this.restorePairing();
    this.tray.setStatus(['状态：启动中', 'Host ID：—', `分享码：${SHARE_CODE}`]);
    this.tray.setState('reconnecting', '', 'Orbis Host 启动中');
    this.spawnGuard();
    this.spawnHost();
    // 每次启动先自检快捷方式与连通性，Host 连接需要几秒，延后 4s 做首次判定
    this.checkConnectivity();
    setTimeout(() => this.checkConnectivity(), 4000);
    this.connTimer = setInterval(() => this.checkConnectivity(), 30000);
    this.timer = setInterval(() => this.refresh(), 2000);
    // 应用层加密对话快照：启动后同步一次，之后每 60s 仅在会话/消息数变化时增量上传。
    this.lastCacheSig = '';
    setTimeout(() => this.syncDialogCache(), 3000);
    this.cacheTimer = setInterval(() => this.syncDialogCache(), 60000);
    this.refresh();
    process.on('SIGINT', () => this.shutdown());
    process.on('SIGTERM', () => this.shutdown());
  }

  /** 读取 tray-guard.lock 中确实存活的看护 PID（可能由 Startup 独立拉起）。 */
  guardAlivePid() {
    try {
      const pid = Number(fs.readFileSync(path.join(HOME_ORBIS, 'tray-guard.lock'), 'utf8').trim());
      if (pid && pid !== process.pid && isPidAlive(pid)) return pid;
    } catch {}
    return 0;
  }

  /** 复用已有看护进程，或派生一个；与 guard.js 互保，主进程异常退出后 3 秒内自动拉回。 */
  spawnGuard() {
    if (this.stopping) return;
    const existing = this.guardAlivePid();
    if (existing) { this.guardPid = existing; return; }
    // 由 guard.js 自己的 tray-guard.lock 做单实例裁决：避免主进程误判陈旧锁 PID 而不派生。
    const child = spawn(process.execPath, [path.join(__dirname, 'guard.js')], {
      cwd: __dirname, windowsHide: true, detached: true, stdio: 'ignore',
      execArgv: ['--max-old-space-size=32'],
    });
    child.on('error', () => {});
    child.unref();
    this.guardPid = child.pid;
  }

  async spawnHost() {
    // clearStaleLoopback() 是异步的：必须防重入，否则 start() 与 checkConnectivity() 兜底
    // 会并发拉起两个 Host，一个占住单实例锁，另一个反复报「此状态目录已有正在运行的 Host」。
    if (this.stopping || this.spawning || this.child) return;
    if (pairingWindowActive()) {
      this.tray.setState('reconnecting', '', 'Orbis 配对窗口开启中，稍后自动恢复 Host');
      return;
    }
    this.spawning = true;
    try {
      await clearStaleLoopback();
      if (this.stopping || this.child || pairingWindowActive()) return;
      if (!fs.existsSync(HOST_SCRIPT)) {
        this.tray.setStatus([`状态：找不到 Host 入口`, `路径：${HOST_SCRIPT}`, `分享码：${SHARE_CODE}`]);
        this.tray.setState('offline', '', 'Host 入口不存在');
        return;
      }
      const env = {
        ...process.env,
        ORBIS_CODEX_ENTRY: process.env.ORBIS_CODEX_ENTRY || CODEX_ENTRY,
        ORBIS_SHARE_CODE: SHARE_CODE,
        ORBIS_DISABLE_UPDATE_CHECK: '1',
        // 常驻 Host 走 App/网页控制台自动化，不额外弹本机 Codex TUI 窗口；
        // 同时剥离沙箱继承的 TERM=dumb，避免子进程 codex CLI 卡在
        // "WARNING: TERM is set to dumb ... Continue anyway? [y/N]"。
        ORBIS_CODEX_HEAD: process.env.ORBIS_CODEX_HEAD || '0',
      };
      delete env.TERM;
      const out = fs.openSync(HOST_LOG, 'a');
      // Windows 上 hostCliProfile().headless=false，必须显式 --codex 才会预启动并注册
      // Codex 终端后端；否则手机发 runtime.command 会收到 runtime_offline。
      this.child = spawn(process.execPath, [HOST_SCRIPT, 'host', '--codex'], {
        cwd: ORBIS_ROOT, env, stdio: ['ignore', out, out], windowsHide: true,
      });
      fs.closeSync(out);
      this.restartDelay = 2000;
      this.tray.setState('reconnecting', '', 'Orbis Host 启动中');
      this.child.on('exit', (code, sig) => {
        this.child = null;
        if (this.stopping) return;
        const delay = this.restartDelay;
        this.restartDelay = Math.min(this.restartDelay * 2, 30000);
        this.pendingRestart = true;
        fs.appendFileSync(HOST_LOG, `[tray] Host 退出 (code=${code}, sig=${sig})，${delay / 1000}s 后重启\n`);
        this.tray.setState('reconnecting', '', `Host 退出，${delay / 1000}s 后重启`);
        setTimeout(() => {
          if (this.stopping) return;
          this.pendingRestart = false;
          this.spawnHost();
        }, delay);
      });
    } finally {
      this.spawning = false;
    }
  }

  /**
   * 恢复仍在有效期内的配对二维码：面板重开/常驻重启后不应丢失已生成的二维码。
   * 只接受与 pairing-link.txt 同源、且 exp 未过期的 v2 载荷，过期内容直接清空。
   */
  restorePairing() {
    if (this.pairingLinkChild || this.pairingActive) return false;
    try {
      const json = fs.readFileSync(path.join(HOME_ORBIS, 'pending-pairing.json'), 'utf8').trim();
      const link = fs.readFileSync(PAIRING_LINK_FILE, 'utf8').trim();
      const payload = JSON.parse(json);
      const encoded = link.split('payload=')[1] || '';
      const sameSource = encoded && Buffer.from(encoded, 'base64url').toString('utf8').trim() === json;
      if (sameSource && Number(payload.exp) > Date.now() / 1000 + 30) {
        this.tray.setPairingLink(link, json);
        return true;
      }
    } catch {}
    this.tray.setPairingLink('', '');
    return false;
  }

  /**
   * 本地端托盘配对入口：调起本地端 `orbis pair` 生成一次性配对链接/JSON/二维码。
   * 配对协议与 E2E 密钥由 Orbis Host 提供；这里只做常驻窗口协调与输出形式。
   * v2 载荷会复制到剪贴板（App「手动输入」可直接粘贴），同时写入
   * `~/.orbis/pairing-link.txt`（orbis://pair?payload=...）供深链版 App 一键唤起。
   */
  startPairingLink() {
    if (this.pairingLinkChild || this.pairingActive) {
      this.tray.setState('reconnecting', '', '配对窗口已开启，请查看剪贴板或 pairing-link.txt');
      return;
    }
    this.pairingActive = true;
    this.linkStartedAt = Date.now();
    this.tray.setPairingLink('', '');
    this.tray.setState('reconnecting', '', '正在生成本地端配对链接…');
    this.tray.show();
    // 暂停常驻 Host，避免同 hostId 与 orbis pair 在 Relay 上互踢。
    if (this.child) {
      try {
        execFileSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
      } catch {}
      this.child = null;
    }
    // 等旧 Host 释放 loopback.json 单实例锁，否则 orbis pair 会报「此状态目录已有正在运行的 Host」。
    const waitUntil = Date.now() + 2000;
    while (Date.now() < waitUntil) {
      try {
        const lb = JSON.parse(fs.readFileSync(LOOPBACK_FILE, 'utf8'));
        if (!lb.pid || !isPidAlive(lb.pid)) break;
      } catch { break; }
      require('child_process').spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},120)'], { stdio: 'ignore', timeout: 1500 });
    }
    const child = spawn(process.execPath, [path.join(__dirname, 'pair-qr.js')], {
      cwd: __dirname, windowsHide: true, stdio: 'ignore',
    });
    this.pairingLinkChild = child;
    child.on('exit', () => {
      this.pairingLinkChild = null;
      this.pairingActive = false;
      this.tray.setPairingLink('', '');
      try { fs.unlinkSync(PAIRING_FLAG); } catch {}
      this.tray.setState('reconnecting', '', '配对窗口结束，正在恢复常驻 Host');
      this.spawnHost();
    });
  }

  /** 把最近 Codex 会话加密快照同步到云站；云端只存密文，不解密。 */
  async syncDialogCache() {
    if (this.stopping || this.cacheSyncing) return;
    this.cacheSyncing = true;
    try {
      const m = DialogCache.snapshotMetrics();
      const sig = `${m.sessions}:${m.messages}`;
      if (sig === this.lastCacheSig) return;
      const r = await DialogCache.sync();
      this.lastCacheSig = sig;
      fs.appendFileSync(path.join(HOME_ORBIS, 'dialog-cache.log'),
        `${new Date().toISOString()} ok sessions=${r.sessions} messages=${r.messages} bytes=${r.bytes}\n`);
    } catch (e) {
      fs.appendFileSync(path.join(HOME_ORBIS, 'dialog-cache.log'),
        `${new Date().toISOString()} fail ${e.message}\n`);
    } finally {
      this.cacheSyncing = false;
    }
  }

  /** 每次启动（并每 30s）做全链路连通自检；快捷方式失效时自动重建。 */
  async checkConnectivity() {
    // 兜底拉起：配对窗口结束后或 Host 意外退出未被 on('exit') 捕获时，自检自动恢复常驻。
    if (!this.child && !this.spawning && !this.pendingRestart && !this.pairingLinkChild && !pairingWindowActive()) this.spawnHost();
    const repaired = ensureShortcuts();
    const hostAlive = !!this.child;
    const codexOk = Boolean(CODEX_ENTRY) && fs.existsSync(CODEX_ENTRY);
    const shortcutsOk = SHORTCUT_PATHS.every((p) => fs.existsSync(p));
    let relayOk = false, cloudStore = 'unknown', hosts = 0, relayErr = '';
    try {
      const diagUrl = `${RELAY_URL.replace(/^wss:/, 'https:')}/v1/diag?sharecode=${encodeURIComponent(SHARE_CODE)}`;
      const res = await fetch(diagUrl, { signal: AbortSignal.timeout(7000) });
      if (res.ok) {
        const d = await res.json();
        relayOk = d.status === 'ok' && d.hosts >= 1;
        cloudStore = d.storeMode || 'memory';
        hosts = d.hosts ?? 0;
      } else relayErr = `HTTP ${res.status}`;
    } catch (e) { relayErr = e.message; }
    const ok = relayOk && hostAlive && codexOk && shortcutsOk;
    const result = {
      time: new Date().toISOString(),
      ok, relayOk, hostAlive, codexOk, shortcutsOk,
      cloudStore, hosts, repairedShortcuts: repaired, relayErr,
      summary: `自检${ok ? '✓' : '✗'} 云端${relayOk ? '✓' : '✗'} Host${hostAlive ? '✓' : '✗'} Codex${codexOk ? '✓' : '✗'} 快捷方式${shortcutsOk ? '✓' : '✗'}`,
    };
    try { fs.writeFileSync(CONNECTIVITY_FILE, JSON.stringify(result, null, 2)); } catch {}
    try {
      fs.appendFileSync(CONNECTIVITY_LOG,
        `[${result.time}] ${result.summary} store=${cloudStore} hosts=${hosts} repaired=${repaired.length}${relayErr ? ' err=' + relayErr : ''}\n`);
    } catch {}
    this.connectivity = result;
    return result;
  }

  refresh() {
    // 双击快捷方式时新实例留下的请求：展开状态面板，避免「点了没反应」。
    if (fs.existsSync(SHOW_PANEL_FLAG)) {
      try { fs.unlinkSync(SHOW_PANEL_FLAG); } catch {}
      this.tray.show();
    }
    if (!this.guardAlivePid()) this.spawnGuard();
    const s = readStatus();
    const alive = !!this.child;
    const pairing = this.pairingLinkChild || pairingWindowActive();
    let linkReady = false;
    // 常驻重启后 pairingLinkChild/linkStartedAt 会丢失，改用 pairing.window 的创建时间兜底，
    // 避免面板误报「即将生成配对链接与二维码」而看不到已生成的二维码。
    let windowStartedAt = 0;
    try { windowStartedAt = fs.statSync(PAIRING_FLAG).mtimeMs; } catch {}
    const pairStartedAt = Math.max(this.linkStartedAt || 0, windowStartedAt);
    if ((this.pairingLinkChild || windowStartedAt) && pairStartedAt) {
      try { linkReady = fs.statSync(PAIRING_LINK_FILE).mtimeMs > pairStartedAt; } catch {}
    }
    // 链接生成后主动弹出状态面板展示完整 orbis://pair 链接，并同步可粘贴的 v2 JSON。
    if (linkReady && this.pairingShownAt !== this.linkStartedAt) {
      try {
        const link = fs.readFileSync(PAIRING_LINK_FILE, 'utf8').trim();
        const json = fs.readFileSync(path.join(HOME_ORBIS, 'pending-pairing.json'), 'utf8').trim();
        this.tray.setPairingLink(link, json);
        this.tray.show();
        this.pairingShownAt = this.linkStartedAt;
      } catch {}
    }
    const state = alive ? s.state : pairing ? 'reconnecting' : 'offline';
    const tip = alive
      ? `Orbis Host · ${s.stateText}${s.activeSessions ? ` · ${s.activeSessions} 个活跃会话` : ''}`
      : linkReady ? '配对内容已复制到剪贴板 · 请在 App 粘贴或点链接'
      : pairing ? 'Orbis 配对窗口开启中' : 'Orbis Host 未运行';
    this.tray.setState(state, s.badge, tip);
    this.tray.setStatus([
      `状态：${s.stateText}${alive ? '' : '（进程未运行）'}　活跃会话：${s.activeSessions}　${this.connectivity?.summary || '自检中…'}`,
      `Host ID：${s.hostId}`,
      linkReady
        ? `配对内容已复制到剪贴板 · 完整链接见 ~/.orbis/pairing-link.txt`
        : pairing ? `配对窗口开启中 · 即将生成配对链接与二维码`
        : `云端 Relay：${RELAY_URL}　分享码：${SHARE_CODE}`,
    ]);
    if (this.tray.visible) this.tray.setLog(s.log.split(/\r?\n/).slice(-12).join('\n').slice(-2000));
  }

  shutdown() {
    if (this.stopping) return;
    this.stopping = true;
    clearInterval(this.timer);
    clearInterval(this.connTimer);
    clearInterval(this.cacheTimer);
    let guardPid = this.guardPid;
    try {
      guardPid = Number(fs.readFileSync(path.join(HOME_ORBIS, 'tray-guard.lock'), 'utf8').trim()) || guardPid;
    } catch {}
    if (guardPid) {
      try {
        execFileSync('taskkill', ['/PID', String(guardPid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
      } catch {}
      this.guardPid = null;
    }
    if (this.child) {
      try {
        execFileSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], { stdio: 'ignore', timeout: 5000 });
      } catch {}
      this.child = null;
    }
    this.tray.stop();
    releaseSingleInstance();
    process.exit(0);
  }
}

if (require.main === module) new Launcher().start();
module.exports = { Launcher, readStatus };
