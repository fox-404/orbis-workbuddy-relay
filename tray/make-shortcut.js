'use strict';
/**
 * 生成标准 Windows .lnk 快捷方式（MS-SHLLINK，纯 Node，无 COM / 外部依赖）。
 * 用法：node tray/make-shortcut.js
 * 目标：node.exe "launcher.js"（直接启动，绕开 wscript.exe 被安全策略拦截的问题；
 *       launcher.js 启动即调用 hideConsole() 隐藏控制台，ShowCommand=7 最小化启动）
 */
const fs = require('fs');
const path = require('path');
const os = require('os');

const HAS_LINK_INFO = 0x2;
const HAS_NAME = 0x4;
const HAS_WORKING_DIR = 0x10;
const HAS_ARGUMENTS = 0x20;
const HAS_ICON_LOCATION = 0x40;
const IS_UNICODE = 0x80;

function strData(text) {
  const buf = Buffer.from(text, 'utf16le');
  const len = Buffer.alloc(2);
  len.writeUInt16LE(text.length, 0);
  return Buffer.concat([len, buf]);
}

function makeShortcut({ target, args, workingDir, icon, description, showCommand = 1 }) {
  const header = Buffer.alloc(76);
  header.writeUInt32LE(76, 0x00);
  Buffer.from('0114020000000000c000000000000046', 'hex').copy(header, 0x04);
  header.writeUInt32LE(
    HAS_LINK_INFO | HAS_NAME | HAS_WORKING_DIR | HAS_ARGUMENTS | HAS_ICON_LOCATION | IS_UNICODE, 0x14,
  );
  header.writeUInt32LE(0, 0x18); // FileAttributes
  // 0x1C..0x33: Creation/Access/Write FILETIME = 0
  header.writeUInt32LE(0, 0x34); // FileSize
  header.writeUInt32LE(0, 0x38); // IconIndex
  header.writeUInt32LE(showCommand, 0x3C); // ShowCommand (7 = SW_SHOWMINNOACTIVE)
  header.writeUInt16LE(0, 0x40); // HotKey
  header.writeUInt16LE(0, 0x42); // Reserved1
  header.writeUInt32LE(0, 0x44); // Reserved2
  header.writeUInt32LE(0, 0x48); // Reserved3

  // LinkInfo：绝对路径目标（纯 ASCII 的 node-launcher.exe，中文路径放在 StringData 的 UTF-16LE 字段）
  const volumeId = Buffer.alloc(17);
  volumeId.writeUInt32LE(17, 0);
  volumeId.writeUInt32LE(3, 4); // DRIVE_FIXED
  volumeId.writeUInt32LE(0, 8);
  volumeId.writeUInt32LE(0x10, 12);
  volumeId[16] = 0;
  const localBase = Buffer.from(`${target}\0`, 'latin1');
  const suffix = Buffer.from('\0', 'latin1');
  const linkInfo = Buffer.alloc(0x1C);
  linkInfo.writeUInt32LE(0x1C + volumeId.length + localBase.length + suffix.length, 0);
  linkInfo.writeUInt32LE(0x1C, 4); // LinkInfoHeaderSize
  linkInfo.writeUInt32LE(1, 8); // VolumeIDAndLocalBasePath
  linkInfo.writeUInt32LE(0x1C, 12); // VolumeIDOffset
  linkInfo.writeUInt32LE(0x1C + volumeId.length, 16); // LocalBasePathOffset
  linkInfo.writeUInt32LE(0, 20); // CommonNetworkRelativeLinkOffset
  linkInfo.writeUInt32LE(0x1C + volumeId.length + localBase.length, 24); // CommonPathSuffixOffset

  const body = Buffer.concat([
    linkInfo, volumeId, localBase, suffix,
    strData(description),
    strData(workingDir),
    strData(args),
    strData(icon),
    Buffer.alloc(4), // ExtraData terminal block
  ]);
  return Buffer.concat([header, body]);
}

const TRAY = __dirname;
const LAUNCHER = path.join(TRAY, 'launcher.js');
const GUARD = path.join(TRAY, 'guard.js');
/**
 * 快捷方式的目标不能指向 WorkBuddy 内置 node 的版本目录（升级会删旧版本导致 lnk 失效）。
 * 在 ~/.orbis/ 建一份同卷硬链接（0 额外磁盘空间，原路径被删仍可用），失败则回退复制或当前 node。
 */
function stableNodeExe() {
  const stable = path.join(os.homedir(), '.orbis', 'node-launcher.exe');
  if (fs.existsSync(stable)) return stable;
  try {
    fs.mkdirSync(path.dirname(stable), { recursive: true });
    fs.linkSync(process.execPath, stable);
    return stable;
  } catch {}
  try {
    fs.copyFileSync(process.execPath, stable);
    return stable;
  } catch {}
  return process.execPath;
}
const SHORTCUT_PATHS = [
  path.join(process.env.USERPROFILE, 'Desktop', 'Orbis Host.lnk'),
  path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Orbis Host.lnk'),
  path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Orbis Host.lnk'),
];

function makeLauncherShortcut() {
  return makeShortcut({
    target: stableNodeExe(),
    args: `"${LAUNCHER}"`,
    workingDir: TRAY,
    icon: `${path.join(TRAY, 'orbis.ico')},0`,
    description: 'Orbis Host · WorkBuddy 云端中继',
    showCommand: 7,
  });
}

/**
 * Startup 快捷方式直接启动独立看护进程 guard.js（由 Explorer 登录拉起，
 * 不落在 WorkBuddy 会话进程树内），guard 再 detached 拉起 launcher；
 * 桌面/开始菜单快捷方式仍指向 launcher.js，双击时若常驻已在运行会展开状态面板。
 */
function makeStartupGuardShortcut() {
  return makeShortcut({
    target: stableNodeExe(),
    args: `"${GUARD}"`,
    workingDir: TRAY,
    icon: `${path.join(TRAY, 'orbis.ico')},0`,
    description: 'Orbis Host 常驻看护',
    showCommand: 7,
  });
}

/** 重建 lnk 后通知 Explorer 刷新图标缓存，避免桌面显示旧图标/白图标。 */
function refreshIconCache() {
  try {
    const koffi = require('koffi');
    const SHChangeNotify = koffi.load('shell32.dll').func('void SHChangeNotify(int32, uint32, void*, void*)');
    SHChangeNotify(0x08000000, 0x0000, null, null); // SHCNE_ASSOCCHANGED / SHCNF_IDLIST
    return true;
  } catch { return false; }
}

/**
 * 每次启动/自检校验三处快捷方式：目标文件与图标必须存在、参数与 ShowCommand 正确，
 * 任一不满足即重建并刷新图标缓存。返回 repaired 路径列表。
 */
function ensureShortcuts() {
  const content = makeLauncherShortcut();
  const startupContent = makeStartupGuardShortcut();
  const nodeExe = stableNodeExe();
  const iconFile = path.join(TRAY, 'orbis.ico');
  const targetNeedle = Buffer.from(`${nodeExe}\0`, 'latin1');
  const iconNeedle = Buffer.from(iconFile, 'utf16le');
  const repaired = [];
  for (const out of SHORTCUT_PATHS) {
    const isStartup = out === SHORTCUT_PATHS[2];
    const argsNeedle = Buffer.from(isStartup ? GUARD : LAUNCHER, 'utf16le');
    let ok = false;
    try {
      const buf = fs.readFileSync(out);
      ok = buf.includes(targetNeedle) && buf.includes(argsNeedle) && buf.includes(iconNeedle)
        && fs.existsSync(nodeExe) && fs.existsSync(iconFile)
        && buf.readUInt32LE(0x3c) === 7;
    } catch {}
    if (!ok) {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, isStartup ? startupContent : content);
      repaired.push(out);
    }
  }
  if (repaired.length) refreshIconCache();
  return repaired;
}

if (require.main === module) {
  for (const out of ensureShortcuts()) console.log('LNK repaired:', out);
  refreshIconCache();
  console.log('LNK ok:', SHORTCUT_PATHS.length, 'entries,', makeLauncherShortcut().length, 'bytes');
}
module.exports = { makeShortcut, makeLauncherShortcut, makeStartupGuardShortcut, ensureShortcuts, refreshIconCache, SHORTCUT_PATHS, stableNodeExe };
