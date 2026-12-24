'use strict';
/**
 * 极轻量常驻看护进程：只做一件事——确认 launcher.js 活着，死了就无窗口拉起。
 * 由 launcher.js 以 detached + windowsHide 方式派生，与主进程互保（主进程也看护本进程）。
 * 单实例：tray-guard.lock；主进程正常退出时会先终止本进程，因此主动退出不会被拉回。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const HOME_ORBIS = path.join(os.homedir(), '.orbis');
const LOCK_FILE = path.join(HOME_ORBIS, 'tray.lock');
const GUARD_LOCK = path.join(HOME_ORBIS, 'tray-guard.lock');
const GUARD_LOG = path.join(HOME_ORBIS, 'guard.log');
const LAUNCHER = path.join(__dirname, 'launcher.js');

function log(msg) {
  try { fs.appendFileSync(GUARD_LOG, `[${new Date().toISOString()}] ${msg}\n`); } catch {}
}

function isPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

fs.mkdirSync(HOME_ORBIS, { recursive: true });
if (fs.existsSync(GUARD_LOCK)) {
  const old = Number(fs.readFileSync(GUARD_LOCK, 'utf8').trim());
  if (old && old !== process.pid && isPidAlive(old)) process.exit(0);
}
fs.writeFileSync(GUARD_LOCK, String(process.pid));

function launch() {
  try {
    const child = spawn(process.execPath, [LAUNCHER], {
      cwd: __dirname, windowsHide: true, detached: true, stdio: 'ignore',
    });
    child.on('error', (e) => log(`spawn error: ${e.message}`));
    child.unref();
    log(`launch launcher pid=${child.pid}`);
  } catch (e) { log(`launch failed: ${e.message}`) }
}

log(`guard started pid=${process.pid} launcher=${LAUNCHER}`);

// 定时器不 unref：本进程必须常驻；3 秒一次 PID 检查，内存开销极小。
setInterval(() => {
  let pid = 0;
  try { pid = Number(fs.readFileSync(LOCK_FILE, 'utf8').trim()); } catch {}
  if (!pid || !isPidAlive(pid)) launch();
}, 3000);

process.on('exit', () => {
  try {
    if (fs.readFileSync(GUARD_LOCK, 'utf8').trim() === String(process.pid)) fs.unlinkSync(GUARD_LOCK);
  } catch {}
});
