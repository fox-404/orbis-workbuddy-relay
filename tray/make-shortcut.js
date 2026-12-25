'use strict';
/**
 * 生成标准 Windows .lnk 快捷方式（MS-SHLLINK，纯 Node，无 COM / 外部依赖）。
 * 用法：node tray/make-shortcut.js
 * 目标：node.exe "launcher.js"（直接启动，绕开 wscript.exe 被安全策略拦截的问题；
 *       launcher.js 启动即调用 hideConsole() 隐藏控制台，ShowCommand=7 最小化启动）
 */
const fs = require('fs');
const path = require('path');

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

  // LinkInfo：绝对路径目标（本例为纯 ASCII 的 wscript.exe，中文路径放在 StringData 的 UTF-16LE 字段）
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
const NODE_EXE = process.execPath;
const LAUNCHER = path.join(TRAY, 'launcher.js');
const SHORTCUT_PATHS = [
  path.join(process.env.USERPROFILE, 'Desktop', 'Orbis Host.lnk'),
  path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Orbis Host.lnk'),
  path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'Orbis Host.lnk'),
];

function makeLauncherShortcut() {
  return makeShortcut({
    target: NODE_EXE,
    args: `"${LAUNCHER}"`,
    workingDir: TRAY,
    icon: `${path.join(TRAY, 'orbis.ico')},0`,
    description: 'Orbis Host · WorkBuddy 云端中继',
    showCommand: 7,
  });
}

/** 每次启动校验三处快捷方式；缺失或仍指向旧 wscript.exe 链时自动重建。返回 repaired 路径列表。 */
function ensureShortcuts() {
  const content = makeLauncherShortcut();
  const targetNeedle = Buffer.from(`${NODE_EXE}\0`, 'latin1');
  const argsNeedle = Buffer.from(LAUNCHER, 'utf16le');
  const repaired = [];
  for (const out of SHORTCUT_PATHS) {
    let ok = false;
    try {
      const buf = fs.readFileSync(out);
      ok = buf.includes(targetNeedle) && buf.includes(argsNeedle);
    } catch {}
    if (!ok) {
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, content);
      repaired.push(out);
    }
  }
  return repaired;
}

if (require.main === module) {
  for (const out of ensureShortcuts()) console.log('LNK repaired:', out);
  console.log('LNK ok:', SHORTCUT_PATHS.length, 'entries,', makeLauncherShortcut().length, 'bytes');
}
module.exports = { makeShortcut, makeLauncherShortcut, ensureShortcuts, SHORTCUT_PATHS };
