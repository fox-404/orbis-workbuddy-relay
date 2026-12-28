'use strict';
/**
 * 状态面板门禁测试（机械判据，可重复执行，结果落盘 ~/.orbis/panel-gate.log）
 * 用法：node tray/panel-gate.js
 * 0=全绿，1=有门禁失败。只读业务代码 + 通过 show.panel 触发常驻弹窗，不改业务状态。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFileSync } = require('child_process');
const koffi = require('koffi');

const HOME = path.join(os.homedir(), '.orbis');
const TRAY_DIR = __dirname;
const LOG = path.join(HOME, 'panel-gate.log');
const TRAY_LOG = path.join(HOME, 'tray.log');
const SHOW_FLAG = path.join(HOME, 'show.panel');
const user32 = koffi.load('user32.dll');
try { user32.func('bool SetProcessDPIAware()')(); } catch {}
const GATE_RECT = koffi.struct('GATE_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });

const api = {
  FindWindowW: user32.func('void* FindWindowW(const char16_t*, const char16_t*)'),
  IsWindowVisible: user32.func('bool IsWindowVisible(void*)'),
  GetWindowRect: user32.func('bool GetWindowRect(void*, _Out_ GATE_RECT*)'),
  GetDlgItem: user32.func('void* GetDlgItem(void*, int32)'),
  GetWindowTextW: user32.func('int32 GetWindowTextW(void*, char16_t*, int32)'),
  SendMessageBuf: user32.func('intptr_t SendMessageW(void*, uint32, uintptr_t, void*)'),
  GetSystemMetrics: user32.func('int32 GetSystemMetrics(int32)'),
  LoadImageW: user32.func('void* LoadImageW(void*, const char16_t*, uint32, int32, int32, uint32)'),
  DestroyIcon: user32.func('bool DestroyIcon(void*)'),
};

const num = (v) => (v == null || v === 0 ? 0 : (typeof v === 'bigint' ? v : BigInt(Math.trunc(v))));
const results = [];
function gate(id, name, ok, evidence) {
  results.push({ id, name, ok: !!ok, evidence });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} ${name} :: ${evidence}`);
}
function readText(hwnd) {
  if (!hwnd) return '';
  const buf = Buffer.alloc(1024 * 2);
  const n = api.GetWindowTextW(hwnd, buf, 1024);
  return n > 0 ? buf.slice(0, n * 2).toString('utf16le') : '';
}
function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}
function readLock(name) {
  try { return Number(fs.readFileSync(path.join(HOME, name), 'utf8').trim()); } catch { return 0; }
}

async function main() {
  // G1 进程与锁一致
  const lockPid = readLock('tray.lock');
  const guardPid = readLock('tray-guard.lock');
  gate('G1', '常驻锁 PID 存活', lockPid > 0 && pidAlive(lockPid) && guardPid > 0 && pidAlive(guardPid),
    `tray.lock=${lockPid} tray-guard.lock=${guardPid}`);

  // 前置：等启动瞬态自检收敛（Host 连上云端通常需 4~30s），避免门禁误判启动窗口。
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      const c = JSON.parse(fs.readFileSync(path.join(HOME, 'connectivity.json'), 'utf8'));
      if (c.ok && c.hosts >= 1) { ready = true; break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 500));
  }
  gate('G0', '全链路自检收敛', ready, ready ? 'connectivity.json ok=true hosts>=1' : '40s 内未收敛');

  // G2 托盘图标注册
  const trayLog = fs.existsSync(TRAY_LOG) ? fs.readFileSync(TRAY_LOG, 'utf8') : '';
  const adds = trayLog.trim().split('\n').filter((l) => l.includes('action=0') && l.includes('ok=1'));
  gate('G2', '托盘图标 NIM_ADD 成功', adds.length > 0, adds.slice(-1)[0] || 'no NIM_ADD ok=1');

  // G3 通过 show.panel 触发常驻弹出面板，并检查右下角坐标
  const before = trayLog.length;
  try { fs.writeFileSync(SHOW_FLAG, String(process.pid)); } catch {}
  let showLine = '';
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const cur = fs.readFileSync(TRAY_LOG, 'utf8');
    const added = cur.slice(before).trim().split('\n').filter((l) => l.includes('] show '));
    if (added.length) { showLine = added.slice(-1)[0]; break; }
  }
  let rectOk = false;
  let rectEvidence = showLine || 'show 未触发（6s 内无 tray.log show 记录）';
  const m = showLine.match(/visible=(true|false) rect=(\d+),(\d+),(\d+),(\d+)/);
  if (m) {
    const sw = api.GetSystemMetrics(0), sh = api.GetSystemMetrics(1);
    const [l, t, r, b] = [+m[2], +m[3], +m[4], +m[5]];
    // 面板高 460px，右下角定位时 top 可低于屏幕中线；判据看右边距/底边距。
    rectOk = m[1] === 'true' && r >= sw - 32 && b >= sh - 80 && r <= sw + 40 && b <= sh + 80;
    rectEvidence = `visible=${m[1]} rect=${l},${t},${r},${b} screen=${sw}x${sh}`;
  }
  gate('G3', '面板弹出且位于右下角', rectOk, rectEvidence);

  // G4 顶层窗口可见 + 子控件与按钮
  const hwnd = num(api.FindWindowW(null, 'Orbis Host · WorkBuddy 中继'));
  const wr = { left: 0, top: 0, right: 0, bottom: 0 };
  const gotRect = hwnd ? api.GetWindowRect(hwnd, wr) : false;
  const vis = hwnd ? api.IsWindowVisible(hwnd) : false;
  const controls = {};
  for (const [key, id] of Object.entries({ STATUS: 2001, HOSTID: 2002, PAIRCODE: 2003, LOG: 2004, BTN_PAIR: 2005, BTN_HIDE: 2006, BTN_QUIT: 2007, BTN_LINK: 2009, BTN_JSON: 2010, PAIRLBL: 2011 })) {
    controls[key] = readText(num(api.GetDlgItem(hwnd, id)));
  }
  const btnOk = ['BTN_PAIR', 'BTN_HIDE', 'BTN_QUIT', 'BTN_LINK', 'BTN_JSON'].every((k) => controls[k].length > 0);
  gate('G4', '面板窗口可见且按钮齐全', !!hwnd && vis && gotRect && btnOk,
    `hwnd=${hwnd} visible=${vis} rect=${wr.left},${wr.top},${wr.right},${wr.bottom} buttons=${['BTN_PAIR','BTN_LINK','BTN_JSON','BTN_HIDE','BTN_QUIT'].map((k) => controls[k]).join('/')}`);

  // G5 状态文本含自检与分享码
  const statusOk = controls.STATUS.includes('自检✓') && controls.HOSTID.includes('Host ID') && controls.PAIRCODE.includes('B3PFOZ6IUG');
  gate('G5', '面板状态文本实时正确', statusOk,
    `${controls.STATUS} | ${controls.HOSTID} | ${controls.PAIRCODE}`);

  // G6 静态契约：TrackPopupMenu 返回类型必须是 int32（返回菜单命令 ID 而非 BOOL）
  const ui = fs.readFileSync(path.join(TRAY_DIR, 'win32-ui.js'), 'utf8');
  const tpm = ui.match(/TrackPopupMenu:\s*user32\.func\('([^']+)'\)/);
  gate('G6', '右键菜单返回类型可承载命令 ID', !!tpm && /^int32\b/.test(tpm[1]), tpm ? tpm[1] : 'missing');

  // G7 文案一致性：运行中的面板标签文本分钟数 = relay PAIRING_TTL_MS
  const relay = fs.readFileSync(path.join(TRAY_DIR, '..', 'relay', 'server.js'), 'utf8');
  const ttl = Number((relay.match(/ORBIS_PAIRING_TTL_MS\s*\?\?\s*([\d_]+)/) || [])[1]?.replace(/_/g, '') || 300000);
  const expectMin = ttl / 60000;
  const label = controls.PAIRLBL.match(/配对链接（(\d+)\s*分钟有效/);
  gate('G7', '面板配对有效期文案与 TTL 一致', !!label && Number(label[1]) === expectMin,
    `面板=${label ? label[1] + '分钟' : 'missing'} TTL=${expectMin}分钟`);

  // G8 面板二维码真实图像（实际调 makeQrIcon 生成 HICON，并校验 qrcode 模块矩阵非空）
  const qrHwnd = num(api.GetDlgItem(hwnd, 2012));
  const panelWidth = wr.right - wr.left;
  const { makeQrIcon } = require(path.join(TRAY_DIR, 'win32-ui.js'));
  const qrMod = require(path.join(__dirname, '..', '..', 'Orbis', 'node_modules', 'qrcode'));
  const testPayload = JSON.stringify({
    v: 2, relayUrl: 'wss://orbis-workbuddy-relay.app.workbuddy.host',
    code: 'GATE-QR', hostId: 'gate-test', hostName: 'GATE', hostPub: 'gate', psk: 'gate',
    exp: Math.floor(Date.now() / 1000) + 1800, shareCode: 'B3PFOZ6IUG',
  });
  const qr = (qrMod.default || qrMod).create(testPayload, { errorCorrectionLevel: 'M' });
  const modules = qr.modules;
  const dark = modules.data.filter((v) => v === 1).length;
  const light = modules.data.length - dark;
  const qrIcon = makeQrIcon(testPayload);
  if (qrIcon) api.DestroyIcon(qrIcon);
  gate('G8', '面板二维码真实图像可生成',
    !!qrHwnd && qrIcon !== 0 && modules.size >= 21 && dark > 0 && light > 0 && panelWidth >= 600,
    `ID_QR=${qrHwnd} icon=${qrIcon} modules=${modules.size}x${modules.size} dark=${dark}/${modules.data.length} panelWidth=${panelWidth}`);

  // G9 三处快捷方式完整（目标/参数/图标/ShowCommand）
  const nodeExe = path.join(HOME, 'node-launcher.exe');
  const iconPath = path.join(TRAY_DIR, 'orbis.ico');
  const links = [
    ['Desktop', path.join(os.homedir(), 'Desktop', 'Orbis Host.lnk'), 'launcher.js'],
    ['Programs', path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Orbis Host.lnk'), 'launcher.js'],
    ['Startup', path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Orbis Host.lnk'), 'guard.js'],
  ];
  const parseLnk = (p) => {
    const b = fs.readFileSync(p);
    const li = 0x4c, flags = b.readUInt32LE(0x14), base = b.readUInt32LE(li + 0x10);
    const target = b.slice(li + base, b.indexOf(0, li + base)).toString('latin1');
    let off = li + b.readUInt32LE(li);
    const rs = () => { const n = b.readUInt16LE(off); off += 2; const s = b.slice(off, off + n * 2).toString('utf16le'); off += n * 2; return s; };
    let name = '', wd = '', args = '', icon = '';
    if (flags & 0x4) name = rs();
    if (flags & 0x10) wd = rs();
    if (flags & 0x20) args = rs();
    if (flags & 0x40) icon = rs();
    return { target, args, wd, icon, showCmd: b.readUInt32LE(0x3c) };
  };
  let lnkOk = fs.existsSync(nodeExe) && fs.existsSync(iconPath);
  const lnkDetail = [];
  for (const [label, p, arg] of links) {
    try {
      const d = parseLnk(p);
      const ok = d.target.toLowerCase() === nodeExe.toLowerCase() && fs.existsSync(d.target)
        && d.args.includes(arg) && d.icon.toLowerCase().startsWith(iconPath.toLowerCase()) && d.showCmd === 7;
      lnkOk = lnkOk && ok;
      lnkDetail.push(`${label}:${ok ? 'ok' : 'bad'}`);
    } catch { lnkOk = false; lnkDetail.push(`${label}:missing`); }
  }
  gate('G9', '三处快捷方式完整', lnkOk, lnkDetail.join(' '));

  // G10 Startup 独立看护链（guard 拉起当前 launcher）
  const guardLog = fs.existsSync(path.join(HOME, 'guard.log')) ? fs.readFileSync(path.join(HOME, 'guard.log'), 'utf8') : '';
  const guardLaunched = guardLog.includes(`launch launcher pid=${lockPid}`);
  let startupGuard = false;
  try { startupGuard = parseLnk(links[2][1]).args.includes('guard.js'); } catch {}
  gate('G10', 'Startup 独立看护链', guardLaunched && startupGuard,
    `guard=${guardPid} launcher=${lockPid} guardLogMatched=${guardLaunched} startupArgsGuard=${startupGuard}`);

  // G11 双击桌面快捷方式等价调用 → 面板弹出
  const beforeDbl = fs.readFileSync(TRAY_LOG, 'utf8').length;
  let dblRc = 0, dblErr = '';
  try { execFileSync(nodeExe, [path.join(TRAY_DIR, 'launcher.js')], { stdio: 'ignore', timeout: 8000 }); }
  catch (e) { dblRc = 1; dblErr = String(e.message || e).slice(0, 120); }
  let dblShown = false;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 200));
    if (/\] show .*visible=true/.test(fs.readFileSync(TRAY_LOG, 'utf8').slice(beforeDbl))) { dblShown = true; break; }
  }
  gate('G11', '双击桌面快捷方式弹出面板', dblRc === 0 && dblShown, `exit=${dblRc} shown=${dblShown} ${dblErr}`);

  // G12 图标资源可加载（托盘角标 + lnk 共用 orbis.ico）
  const ico = num(api.LoadImageW(0, iconPath, 1, 0, 0, 0x10));
  if (ico) api.DestroyIcon(ico);
  gate('G12', '托盘与快捷方式图标可加载', !!ico && fs.existsSync(iconPath),
    `icon=${iconPath} hIcon=${ico} size=${fs.existsSync(iconPath) ? fs.statSync(iconPath).size : 0}`);

  // G13 「先开中转再开 Codex」：CODEX_CLI_PATH 用户级登记指向包装器
  let userCodexPath = '';
  try {
    userCodexPath = execFileSync('powershell', ['-NoProfile', '-Command', "[Environment]::GetEnvironmentVariable('CODEX_CLI_PATH','User')"], { encoding: 'utf8' }).trim();
  } catch {}
  const stagedWrapper = path.join(process.env.LOCALAPPDATA || '', 'Orbis', 'wrapper', 'bin', 'codex-launcher.exe');
  gate('G13', 'CODEX_CLI_PATH 指向包装器', !!userCodexPath && userCodexPath.toLowerCase() === stagedWrapper.toLowerCase() && fs.existsSync(stagedWrapper),
    `User=[${userCodexPath}] stagedExists=${fs.existsSync(stagedWrapper)}`);

  // G14 Codex Desktop 包装器端点在线 + Host 已接入
  let ep = null;
  try { ep = JSON.parse(fs.readFileSync(path.join(HOME, 'codex-desktop-endpoint.json'), 'utf8')); } catch {}
  const port = ep?.url ? Number(String(ep.url).match(/:(\d+)/)?.[1] || 0) : 0;
  const pidOk = !!ep?.codexPid && pidAlive(ep.codexPid);
  const tcpOk = port ? await new Promise((res) => {
    const s = net.connect(port, '127.0.0.1');
    s.setTimeout(1500);
    s.on('connect', () => { s.destroy(); res(true); });
    s.on('error', () => res(false));
    s.on('timeout', () => { s.destroy(); res(false); });
  }) : false;
  gate('G14', 'Codex Desktop 端点在线', pidOk && tcpOk, `url=${ep?.url || '-'} codexPid=${ep?.codexPid || '-'} pidAlive=${pidOk} tcp=${tcpOk}`);

  const hostLog = fs.existsSync(path.join(HOME, 'host.log')) ? fs.readFileSync(path.join(HOME, 'host.log'), 'utf8') : '';
  const attached = hostLog.includes('已接入 Codex Desktop app-server（Orbis 包装器）');
  gate('G15', 'Host 已接入桌面会话', attached, `attached=${attached} endpointStartedAt=${ep?.startedAt || '-'}`);

  // G16 Startup 项未被系统禁用（StartupApproved 首字节奇数=禁用）
  let startupDisabled = false;
  try {
    const raw = execFileSync('powershell', ['-NoProfile', '-Command',
      "(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder' -ErrorAction SilentlyContinue).'Orbis Host.lnk'"],
      { encoding: 'utf8' }).trim();
    const first = raw.match(/\{\s*(\d+)\s*,/);
    startupDisabled = !!first && Number(first[1]) % 2 === 1;
  } catch {}
  gate('G16', 'Startup 项未被系统禁用', !startupDisabled, `disabled=${startupDisabled}`);

  // G17 面板重绘清背景契约（防残影叠加）
  const repaintOk = ui.includes('WM_ERASEBKGND') && ui.includes('hbrBackground: num(api.GetStockObject(5))')
    && ui.includes('WS_CLIPSIBLINGS') && !/,\s*SS_SIMPLE\);/.test(ui);
  gate('G17', '面板重绘清背景契约', repaintOk,
    `eraseBkg=${ui.includes('WM_ERASEBKGND')} brush=${ui.includes('GetStockObject(5)')} clips=${ui.includes('WS_CLIPSIBLINGS')} noSS_SIMPLE=${!/,\s*SS_SIMPLE\);/.test(ui)}`);

  // G18 面板置顶契约（防前台锁导致被其他窗口遮挡）
  const topmostOk = ui.includes('SetWindowPos(this.hwnd, -1n') && ui.includes('SetWindowPos(this.hwnd, -2n');
  gate('G18', '面板置顶契约', topmostOk, `topmost=${ui.includes('SetWindowPos(this.hwnd, -1n')} notopmostOnHide=${ui.includes('SetWindowPos(this.hwnd, -2n')}`);

  // G19 DPI 感知契约（防缩放后字体放大裁切控件文字）
  const dpiOk = ui.includes('SetProcessDPIAware()');
  gate('G19', '面板 DPI 感知契约', dpiOk, `SetProcessDPIAware=${ui.includes('SetProcessDPIAware()')}`);

  // G20 「生成配对链接」按钮/右键菜单真实接线到 startPairingLink，并支持有效二维码恢复
  const launcher = fs.readFileSync(path.join(TRAY_DIR, 'launcher.js'), 'utf8');
  const wired = /if \(cmd === MENU_COPY\) this\.generatePairing\(\)/.test(ui)
    && /if \(id === ID_COPY\) this\.generatePairing\(\)/.test(ui)
    && /generatePairing\(\)\s*\{\s*if \(this\.onCopy\) this\.onCopy\(\);/.test(ui)
    && /onCopy:\s*\(\)\s*=>\s*this\.startPairingLink\(\)/.test(launcher)
    && /this\.restorePairing\(\)/.test(launcher);
  gate('G20', '生成配对链接按钮接线到配对窗口', wired,
    `menu=${/MENU_COPY\) this\.generatePairing\(\)/.test(ui)} btn=${/ID_COPY\) this\.generatePairing\(\)/.test(ui)} callback=${/onCopy:\s*\(\)\s*=>\s*this\.startPairingLink\(\)/.test(launcher)} restore=${/this\.restorePairing\(\)/.test(launcher)}`);

  // G21 日志框与配对链接框真实存在（WS_BORDER 误传 exStyle 会静默创建失败），且 499 字符长链接可写入读回
  const logHwnd = num(api.GetDlgItem(hwnd, 2004));
  const linkHwnd = num(api.GetDlgItem(hwnd, 2008));
  let longLinkOk = false, longLinkLen = 0;
  if (linkHwnd) {
    const beforeBuf = Buffer.alloc(4000);
    const beforeLen = api.SendMessageBuf(linkHwnd, 0x000D, 2000, beforeBuf); // WM_GETTEXT
    const before = beforeBuf.slice(0, Math.max(0, beforeLen * 2)).toString('utf16le');
    const probe = `orbis://pair?payload=${'A'.repeat(479)}`;
    api.SendMessageBuf(linkHwnd, 0x000C, 0, Buffer.from(`${probe}\0`, 'utf16le')); // WM_SETTEXT
    const afterBuf = Buffer.alloc(4000);
    const afterLen = api.SendMessageBuf(linkHwnd, 0x000D, 2000, afterBuf);
    longLinkLen = afterLen;
    longLinkOk = afterBuf.slice(0, Math.max(0, afterLen * 2)).toString('utf16le') === probe;
    api.SendMessageBuf(linkHwnd, 0x000C, 0, Buffer.from(`${before}\0`, 'utf16le'));
  }
  gate('G21', '日志框与配对链接框存在且可显示长链接', !!logHwnd && !!linkHwnd && longLinkOk,
    `ID_LOG=${logHwnd} ID_PAIRLINK=${linkHwnd} readback=${longLinkLen}`);

  // G22 配对窗口标记按 PID 存活清理（pair-qr 被强杀后残留标记会让常驻永久不拉起 Host）
  const flagPath = path.join(HOME, 'pairing.window');
  let staleFlag = false;
  try {
    const pid = Number(fs.readFileSync(flagPath, 'utf8').trim());
    staleFlag = pid > 0 && !pidAlive(pid);
  } catch {}
  const flagGuard = launcher.includes('function pairingWindowActive()')
    && /isPidAlive\(pid\)/.test(launcher) && !staleFlag;
  gate('G22', '配对窗口标记按 PID 存活清理', flagGuard,
    `cleanupFn=${launcher.includes('function pairingWindowActive()')} staleFlag=${staleFlag}`);

  const failed = results.filter((r) => !r.ok);
  const stamp = `[${new Date().toISOString()}] panel-gate ${failed.length ? 'FAIL' : 'PASS'} ${results.length - failed.length}/${results.length} ${failed.map((r) => r.id).join(',') || '-'}\n`;
  fs.appendFileSync(LOG, stamp);
  console.log(stamp.trim());
  process.exit(failed.length ? 1 : 0);
}
main().catch((e) => { console.error('GATE_ERROR', e); fs.appendFileSync(LOG, `[${new Date().toISOString()}] panel-gate ERROR ${e.message}\n`); process.exit(2); });
