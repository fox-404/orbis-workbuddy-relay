'use strict';
/**
 * 极轻量 Windows 原生托盘 + 角标 + 状态面板（纯 Win32 / GDI，无 Electron / WebView / Qt）
 * 依赖：koffi（预编译原生插件），内存增量约 5~10 MB。
 */

const path = require('path');
const koffi = require('koffi');
const user32 = koffi.load('user32.dll');
const gdi32 = koffi.load('gdi32.dll');
const kernel32 = koffi.load('kernel32.dll');
const shell32 = koffi.load('shell32.dll');

const GUID = koffi.struct('GUID', {
  Data1: 'uint32', Data2: 'uint16', Data3: 'uint16', Data4: 'uint8[8]',
});
const POINT = koffi.struct('POINT', { x: 'int32', y: 'int32' });
const MSG = koffi.struct('MSG', {
  hwnd: 'void*', message: 'uint32', wParam: 'uintptr_t', lParam: 'intptr_t',
  time: 'uint32', pt: POINT, lPrivate: 'uint32',
});
const WNDPROC = koffi.proto('intptr_t WNDPROC(void* hwnd, uint32 msg, uintptr_t wParam, intptr_t lParam)');
const WNDCLASSEXW = koffi.struct('WNDCLASSEXW', {
  cbSize: 'uint32', style: 'uint32', lpfnWndProc: koffi.pointer(WNDPROC),
  cbClsExtra: 'int32', cbWndExtra: 'int32', hInstance: 'void*', hIcon: 'void*',
  hCursor: 'void*', hbrBackground: 'void*', lpszMenuName: 'char16_t*',
  lpszClassName: 'char16_t*', hIconSm: 'void*',
});
const ICONINFO = koffi.struct('ICONINFO', {
  fIcon: 'int32', xHotspot: 'uint32', yHotspot: 'uint32',
  hbmMask: 'void*', hbmColor: 'void*',
});
const NOTIFYICONDATAW = koffi.struct('NOTIFYICONDATAW', {
  cbSize: 'uint32', hWnd: 'void*', uID: 'uint32', uFlags: 'uint32', uCallbackMessage: 'uint32',
  hIcon: 'void*', szTip: 'char16_t[128]', dwState: 'uint32', dwStateMask: 'uint32',
  szInfo: 'char16_t[256]', uTimeout: 'uint32', szInfoTitle: 'char16_t[64]', dwInfoFlags: 'uint32',
  guidItem: GUID, hBalloonIcon: 'void*',
});
const RECT = koffi.struct('RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
const NOTIFYICONIDENTIFIER = koffi.struct('NOTIFYICONIDENTIFIER', {
  cbSize: 'uint32', hWnd: 'void*', uID: 'uint32', guidItem: GUID,
});

// 进程 DPI 感知：必须早于 CreateWindowExW / GetSystemMetrics，否则 150% 缩放下
// 字体放大而控件按逻辑像素排布，文字被裁切、行间碰撞。
try { user32.func('bool SetProcessDPIAware()')(); } catch {}

const api = {
  GetModuleHandleW: kernel32.func('void* GetModuleHandleW(const char16_t*)'),
  GlobalAlloc: kernel32.func('void* GlobalAlloc(uint32, uintptr_t)'),
  GlobalLock: kernel32.func('void* GlobalLock(void*)'),
  GlobalUnlock: kernel32.func('bool GlobalUnlock(void*)'),
  RegisterClassExW: user32.func('uint16 RegisterClassExW(const WNDCLASSEXW*)'),
  CreateWindowExW: user32.func('void* CreateWindowExW(uint32, const char16_t*, const char16_t*, uint32, int32, int32, int32, int32, void*, void*, void*, void*)'),
  DefWindowProcW: user32.func('intptr_t DefWindowProcW(void*, uint32, uintptr_t, intptr_t)'),
  PeekMessageW: user32.func('bool PeekMessageW(MSG*, void*, uint32, uint32, uint32)'),
  TranslateMessage: user32.func('bool TranslateMessage(const MSG*)'),
  DispatchMessageW: user32.func('intptr_t DispatchMessageW(const MSG*)'),
  PostMessageW: user32.func('bool PostMessageW(void*, uint32, uintptr_t, intptr_t)'),
  ShowWindow: user32.func('int32 ShowWindow(void*, int32)'),
  IsWindowVisible: user32.func('int32 IsWindowVisible(void*)'),
  UpdateWindow: user32.func('bool UpdateWindow(void*)'),
  DestroyWindow: user32.func('bool DestroyWindow(void*)'),
  SetWindowTextW: user32.func('bool SetWindowTextW(void*, const char16_t*)'),
  SetDlgItemTextW: user32.func('bool SetDlgItemTextW(void*, int32, const char16_t*)'),
  GetDlgItem: user32.func('void* GetDlgItem(void*, int32)'),
  SendMessageW: user32.func('intptr_t SendMessageW(void*, uint32, uintptr_t, intptr_t)'),
  // koffi 对超长 const char16_t* 封送会被 Win32 拒绝；WM_SETTEXT 走 UTF-16LE 缓冲区指针。
  SendMessageBuf: user32.func('intptr_t SendMessageW(void*, uint32, uintptr_t, void*)'),
  SetForegroundWindow: user32.func('bool SetForegroundWindow(void*)'),
  SetWindowPos: user32.func('bool SetWindowPos(void*, intptr_t, int32, int32, int32, int32, uint32)'),
  // koffi 对 POINT* 默认按 in 传参，不回写 JS 对象；必须标 _Out_ 才能拿到真实光标坐标，
  // 否则右键菜单恒在 (0,0) 屏幕左上角弹出。
  GetCursorPos: user32.func('bool GetCursorPos(_Out_ POINT*)'),
  CreatePopupMenu: user32.func('void* CreatePopupMenu()'),
  AppendMenuW: user32.func('bool AppendMenuW(void*, uint32, uintptr_t, const char16_t*)'),
  // TPM_RETURNCMD 时返回菜单命令 ID（如 1001），不是 BOOL；bool 在 x64 下只取低 8 位会截断命令。
  TrackPopupMenu: user32.func('int32 TrackPopupMenu(void*, uint32, int32, int32, int32, void*, void*)'),
  DestroyMenu: user32.func('bool DestroyMenu(void*)'),
  PostQuitMessage: user32.func('void PostQuitMessage(int32)'),
  LoadCursorW: user32.func('void* LoadCursorW(void*, void*)'),
  LoadImageW: user32.func('void* LoadImageW(void*, const char16_t*, uint32, int32, int32, uint32)'),
  OpenClipboard: user32.func('bool OpenClipboard(void*)'),
  EmptyClipboard: user32.func('bool EmptyClipboard()'),
  SetClipboardData: user32.func('void* SetClipboardData(uint32, void*)'),
  CloseClipboard: user32.func('bool CloseClipboard()'),
  CreateBitmap: gdi32.func('void* CreateBitmap(int32, int32, uint32, uint32, const void*)'),
  CreateIconIndirect: user32.func('void* CreateIconIndirect(const ICONINFO*)'),
  DeleteObject: gdi32.func('bool DeleteObject(void*)'),
  DestroyIcon: user32.func('bool DestroyIcon(void*)'),
  Shell_NotifyIconW: shell32.func('int32 Shell_NotifyIconW(uint32, void*)'),
  Shell_NotifyIconGetRect: shell32.func('int32 Shell_NotifyIconGetRect(const NOTIFYICONIDENTIFIER*, _Out_ RECT*)'),
  MoveWindow: user32.func('bool MoveWindow(void*, int32, int32, int32, int32, bool)'),
  GetWindowRect: user32.func('bool GetWindowRect(void*, _Out_ RECT*)'),
  GetClientRect: user32.func('bool GetClientRect(void*, _Out_ RECT*)'),
  GetStockObject: gdi32.func('void* GetStockObject(int32)'),
  FillRect: user32.func('int32 FillRect(void*, const RECT*, void*)'),
  GetSystemMetrics: user32.func('int32 GetSystemMetrics(int32)'),
  GetLastError: kernel32.func('uint32 GetLastError()'),
};

// Windows x64 NOTIFYICONDATAW 的完整尺寸是 984 字节（hBalloonIcon 位于 976，8 字节对齐）。
// koffi 默认按 4 字节对齐打包成 976 字节，NIM_ADD 会返回 E_FAIL，导致托盘图标完全不显示。
// 因此这里按 Win32 原生偏移手写缓冲区，绕开 koffi 的结构体对齐差异。
const NID_SIZE = 984;
const NID_OFF = {
  cbSize: 0, hWnd: 8, uID: 16, uFlags: 20, uCallbackMessage: 24,
  hIcon: 32, szTip: 40, dwState: 296, dwStateMask: 300, szInfo: 304,
  uTimeout: 816, szInfoTitle: 820, dwInfoFlags: 948, guidItem: 952, hBalloonIcon: 976,
};

// Win32/GDI 句柄可能是 64 位 BigInt（GDI 对象常以 0xFFFFFFFF 开头），必须原样保留，
// 不能用 Number() 转换，否则精度丢失会导致 CreateIconIndirect 等调用失败。
const num = (v) => (v == null || v === 0 ? 0 : (typeof v === 'bigint' ? v : BigInt(Math.trunc(v))));
const WS_OVERLAPPEDWINDOW = 0x00CF0000;
const WS_VISIBLE = 0x10000000;
const WS_CHILD = 0x40000000;
const WS_VSCROLL = 0x00200000;
const WS_BORDER = 0x00800000;
const ES_MULTILINE = 0x0004;
const ES_READONLY = 0x0800;
const ES_AUTOVSCROLL = 0x0040;
const SS_SIMPLE = 0x0000000B; // 不擦背景，重绘会叠加残影
const SS_LEFT = 0x00000000;   // 默认静态文本，重绘时自动擦除背景
const WS_CLIPSIBLINGS = 0x04000000;
const CS_HREDRAW = 0x0001, CS_VREDRAW = 0x0002;
const WM_ERASEBKGND = 0x0014;
const SS_ICON = 0x00000003;
const SS_REALSIZEIMAGE = 0x00000800;
const STM_SETIMAGE = 0x0172;
const IMAGE_ICON = 1;
const BS_PUSHBUTTON = 0x00000000;
const WM_DESTROY = 0x0002;
const WM_CLOSE = 0x0010;
const WM_COMMAND = 0x0111;
const WM_APP_TRAY = 0x8001;
const WM_NULL = 0x0000;
const WM_SETTEXT = 0x000C;
const WM_SETFONT = 0x0030;
const EM_SETSEL = 0x00B1;
const EM_SCROLLCARET = 0x00B7;
const SW_HIDE = 0;
const SW_SHOW = 5;
const SW_RESTORE = 9;
const NIM_ADD = 0, NIM_MODIFY = 1, NIM_DELETE = 2;
const NIF_MESSAGE = 0x1, NIF_ICON = 0x2, NIF_TIP = 0x4;
const TPM_LEFTALIGN = 0x0000, TPM_RETURNCMD = 0x0100;
const MF_STRING = 0x0000, MF_SEPARATOR = 0x0800;
const WM_RBUTTONUP = 0x0205, WM_LBUTTONUP = 0x0202, WM_LBUTTONDBLCLK = 0x0203;

const ID_STATUS = 2001, ID_HOSTID = 2002, ID_PAIRCODE = 2003, ID_LOG = 2004;
const ID_COPY = 2005, ID_HIDE = 2006, ID_QUIT = 2007;
const ID_PAIRLINK = 2008, ID_COPYLINK = 2009, ID_COPYJSON = 2010, ID_PAIRLBL = 2011, ID_QR = 2012;
const MENU_SHOW = 1001, MENU_COPY = 1002, MENU_QUIT = 1003, MENU_COPYLINK = 1004;

// 3x5 点阵数字，用于角标计数
const DIGITS = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '111', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
};
const STATE_COLORS = {
  connected: [0x35, 0xC8, 0x6A],   // 绿：Relay 已连接
  reconnecting: [0xF0, 0xB4, 0x30], // 黄：重连中
  offline: [0xE0, 0x4B, 0x4B],     // 红：离线
  active: [0x3B, 0x9E, 0xF5],      // 蓝：活跃任务/待处理
};

function makeBadgeIcon(state, badgeText) {
  const W = 16, H = 16;
  const color = Buffer.alloc(W * H * 4); // BGRA
  const mask = Buffer.alloc(H * 4);      // 1bpp, 16bit/行 -> 4字节/行
  const setPx = (x, y, r, g, b, a = 255) => {
    if (x < 0 || y < 0 || x >= W || y >= H) return;
    const i = (y * W + x) * 4;
    color[i] = b; color[i + 1] = g; color[i + 2] = r; color[i + 3] = a;
  };
  // 底色：深蓝灰圆角方块 + 中心 Orbis 环
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const corner = (x < 2 && y < 2) || (x > 13 && y < 2) || (x < 2 && y > 13) || (x > 13 && y > 13);
      if (corner) continue;
      const d = Math.hypot(x - 7, y - 7);
      const ring = d >= 3.2 && d <= 4.8;
      setPx(x, y, ring ? 0xE8 : 0x23, ring ? 0xEF : 0x2B, ring ? 0xF8 : 0x3A);
    }
  }
  // 右下角状态角标圆盘
  const badge = STATE_COLORS[state] || STATE_COLORS.offline;
  const cx = 11.5, cy = 11.5, r = 4.2;
  for (let y = 7; y < 16; y++) {
    for (let x = 7; x < 16; x++) {
      const d = Math.hypot(x - cx, y - cy);
      if (d <= r) {
        const border = d > r - 0.9;
        setPx(x, y, border ? 0x18 : badge[0], border ? 0x1C : badge[1], border ? 0x22 : badge[2]);
      }
    }
  }
  // 角标数字（1~9），无数字时为纯状态点
  const glyph = DIGITS[String(badgeText || '')];
  if (glyph) {
    for (let gy = 0; gy < 5; gy++) {
      for (let gx = 0; gx < 3; gx++) {
        if (glyph[gy][gx] === '1') setPx(10 + gx, 9 + gy, 255, 255, 255);
      }
    }
  }
  const hbmColor = num(api.CreateBitmap(W, H, 1, 32, color));
  const hbmMask = num(api.CreateBitmap(W, H, 1, 1, mask));
  const info = { fIcon: 1, xHotspot: 0, yHotspot: 0, hbmMask, hbmColor };
  const hIcon = num(api.CreateIconIndirect(info));
  api.DeleteObject(hbmColor);
  api.DeleteObject(hbmMask);
  return hIcon;
}

/** 用本地端 v2 配对 JSON 生成面板内二维码图标（纯 GDI，与 pairing-qr.png 同源）。 */
function makeQrIcon(payload) {
  if (!payload) return 0;
  let QRCode;
  try {
    const mod = require(path.join(__dirname, '..', '..', 'Orbis', 'node_modules', 'qrcode'));
    QRCode = mod.default || mod;
  } catch { return 0; }
  let qr;
  try { qr = QRCode.create(payload, { errorCorrectionLevel: 'M' }); } catch { return 0; }
  const size = qr.modules.size, data = qr.modules.data;
  const quiet = 2;
  const scale = Math.max(2, Math.floor(176 / (size + quiet * 2)));
  const W = (size + quiet * 2) * scale, H = W;
  const color = Buffer.alloc(W * H * 4); // BGRA
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const mx = Math.floor(x / scale) - quiet, my = Math.floor(y / scale) - quiet;
      const dark = mx >= 0 && my >= 0 && mx < size && my < size && data[my * size + mx] === 1;
      const i = (y * W + x) * 4;
      color[i] = dark ? 0x18 : 0xFF;
      color[i + 1] = dark ? 0x1C : 0xFF;
      color[i + 2] = dark ? 0x22 : 0xFF;
      color[i + 3] = 255;
    }
  }
  const mask = Buffer.alloc(H * Math.ceil(W / 32) * 4);
  const hbmColor = num(api.CreateBitmap(W, H, 1, 32, color));
  const hbmMask = num(api.CreateBitmap(W, H, 1, 1, mask));
  const hIcon = num(api.CreateIconIndirect({ fIcon: 1, xHotspot: 0, yHotspot: 0, hbmMask, hbmColor }));
  api.DeleteObject(hbmColor);
  api.DeleteObject(hbmMask);
  return hIcon;
}

function setClipboard(text) {
  if (!api.OpenClipboard(0)) return false;
  try {
    api.EmptyClipboard();
    const bytes = Buffer.from(text, 'utf16le');
    const hMem = num(api.GlobalAlloc(0x0002, bytes.length));
    const p = num(api.GlobalLock(hMem));
    if (!p) return false;
    // Node Buffer 无法直接写任意地址；借助 koffi 指针视图写入
    const view = koffi.view(p, bytes.length);
    Buffer.from(view).set(bytes);
    api.GlobalUnlock(hMem);
    api.SetClipboardData(13, hMem); // CF_UNICODETEXT
    return true;
  } finally {
    api.CloseClipboard();
  }
}

class Win32Tray {
  constructor(opts = {}) {
    this.className = opts.className || 'OrbisWorkbuddyTray';
    this.title = opts.title || 'Orbis Host · WorkBuddy 中继';
    this.state = 'offline';
    this.badge = '';
    this.tip = 'Orbis Host 启动中';
    this.statusLines = ['状态：启动中', 'Host ID：—', '配对码：—'];
    this.logText = '';
    this.pairingLink = '';
    this.pairingJson = '';
    this.onShow = opts.onShow || (() => {});
    this.onQuit = opts.onQuit || (() => {});
    this.onCopy = opts.onCopy || null;
    this.hInstance = num(api.GetModuleHandleW(null));
    this.hwnd = 0;
    this.hIcon = 0;
    this.qrIcon = 0;
    this.cbPtr = 0;
    this.visible = false;
    this.msgBuf = koffi.alloc(MSG, 1);
    this.timer = null;
  }

  start() {
    this.cbPtr = koffi.register((hwnd, msg, wParam, lParam) => this.#wndProc(hwnd, msg, wParam, lParam), koffi.pointer(WNDPROC));
    const appIcon = num(api.LoadImageW(0, path.join(__dirname, 'orbis.ico'), 1, 0, 0, 0x10));
    const cls = {
      cbSize: koffi.sizeof(WNDCLASSEXW), style: CS_HREDRAW | CS_VREDRAW, lpfnWndProc: this.cbPtr,
      cbClsExtra: 0, cbWndExtra: 0, hInstance: this.hInstance,
      hIcon: appIcon, hCursor: num(api.LoadCursorW(0, 32512)), hbrBackground: num(api.GetStockObject(5)),
      lpszMenuName: null, lpszClassName: this.className, hIconSm: appIcon,
    };
    if (!api.RegisterClassExW(cls)) throw new Error('RegisterClassExW 失败');
    this.hwnd = num(api.CreateWindowExW(0, this.className, this.title, WS_OVERLAPPEDWINDOW,
      Math.max(0, api.GetSystemMetrics(0) - 736), Math.max(0, api.GetSystemMetrics(1) - 572),
      720, 500, 0, 0, this.hInstance, 0));
    if (!this.hwnd) throw new Error('CreateWindowExW 失败');
    // 显式初始化隐藏态，避免 CreateWindowExW 不带 WS_VISIBLE 时首次 ShowWindow(SW_SHOW)
    // 受进程 STARTUPINFO.wShowWindow 影响被吞掉（表现为面板弹不出来）。
    api.ShowWindow(this.hwnd, SW_HIDE);
    this.#buildControls();
    // 先清掉 Explorer 可能残留的旧图标条目（上一次被强杀没走 NIM_DELETE），再注册新 hwnd。
    this.#notify(NIM_DELETE);
    this.#notify(NIM_ADD);
    this.timer = setInterval(() => this.#pump(), 25);
    this.timer.unref?.();
    return this;
  }

  #buildControls() {
    const mk = (cls, text, id, x, y, w, h, style, ex = 0) =>
      num(api.CreateWindowExW(ex, cls, text, WS_CHILD | WS_VISIBLE | WS_CLIPSIBLINGS | style, x, y, w, h, this.hwnd, id, this.hInstance, 0));
    mk('Static', 'Orbis Host · WorkBuddy 云端中继', 0, 14, 10, 690, 22, SS_LEFT);
    mk('Static', this.statusLines[0], ID_STATUS, 14, 36, 690, 22, SS_LEFT);
    mk('Static', this.statusLines[1], ID_HOSTID, 14, 60, 690, 22, SS_LEFT);
    mk('Static', this.statusLines[2], ID_PAIRCODE, 14, 84, 690, 22, SS_LEFT);
    // WS_BORDER 是窗口 style 不是 dwExStyle：误传 exStyle 会让 CreateWindowExW 报 87 并静默不创建 Edit 控件。
    mk('Edit', '', ID_LOG, 14, 112, 480, 126,
      ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL | WS_VSCROLL | WS_BORDER);
    mk('Static', `配对链接（${pairingTtlMinutes()} 分钟有效，链接与配对内容同源本地端）：`, ID_PAIRLBL, 14, 244, 480, 20, SS_LEFT);
    mk('Edit', this.pairingLink, ID_PAIRLINK, 14, 268, 480, 74,
      ES_MULTILINE | ES_READONLY | ES_AUTOVSCROLL | WS_VSCROLL | WS_BORDER);
    mk('Button', '生成配对链接', ID_COPY, 14, 354, 120, 28, BS_PUSHBUTTON);
    mk('Button', '复制配对链接', ID_COPYLINK, 144, 354, 120, 28, BS_PUSHBUTTON);
    mk('Button', '复制配对内容', ID_COPYJSON, 274, 354, 120, 28, BS_PUSHBUTTON);
    mk('Button', '隐藏到托盘', ID_HIDE, 14, 392, 120, 28, BS_PUSHBUTTON);
    mk('Button', '退出后台', ID_QUIT, 144, 392, 120, 28, BS_PUSHBUTTON);
    mk('Static', '', ID_QR, 510, 112, 180, 180, SS_ICON | SS_REALSIZEIMAGE);
    mk('Static', '扫码配对（App 相机）', 0, 506, 294, 198, 24, SS_LEFT);
  }

  #wndProc(hwnd, msg, wParam, lParam) {
    if (msg === WM_APP_TRAY) {
      const ev = Number(lParam);
      if (ev === WM_RBUTTONUP || ev === WM_LBUTTONUP || ev === WM_LBUTTONDBLCLK) {
        // 单击/双击图标都直接打开状态面板，右键才弹菜单。
        if (ev === WM_LBUTTONUP || ev === WM_LBUTTONDBLCLK) { this.show(); return 0; }
        const pt = { x: 0, y: 0 };
        api.GetCursorPos(pt);
        const menu = num(api.CreatePopupMenu());
        api.AppendMenuW(menu, MF_STRING, MENU_SHOW, '显示状态面板');
        api.AppendMenuW(menu, MF_STRING, MENU_COPY, '生成配对链接');
        api.AppendMenuW(menu, MF_STRING, MENU_COPYLINK, '复制配对链接');
        api.AppendMenuW(menu, MF_SEPARATOR, 0, null);
        api.AppendMenuW(menu, MF_STRING, MENU_QUIT, '退出后台');
        api.SetForegroundWindow(hwnd);
        const cmd = api.TrackPopupMenu(menu, TPM_LEFTALIGN | TPM_RETURNCMD, pt.x, pt.y, 0, hwnd, 0);
        api.DestroyMenu(menu);
        api.PostMessageW(hwnd, WM_NULL, 0, 0);
        if (cmd === MENU_SHOW) this.show();
        else if (cmd === MENU_COPY) this.generatePairing();
        else if (cmd === MENU_COPYLINK) this.copyPairingLink();
        else if (cmd === MENU_QUIT) this.onQuit();
      }
      return 0;
    }
    if (msg === WM_COMMAND) {
      const id = Number(wParam) & 0xffff;
      if (id === ID_COPY) this.generatePairing();
      else if (id === ID_COPYLINK) this.copyPairingLink();
      else if (id === ID_COPYJSON) this.copyPairingJson();
      else if (id === ID_HIDE) this.hide();
      else if (id === ID_QUIT) this.onQuit();
      return 0;
    }
    if (msg === WM_ERASEBKGND) {
      const cr = { left: 0, top: 0, right: 0, bottom: 0 };
      if (api.GetClientRect(hwnd, cr)) api.FillRect(wParam, cr, num(api.GetStockObject(5)));
      return 1;
    }
    if (msg === WM_CLOSE) { this.hide(); return 0; }
    if (msg === WM_DESTROY) { api.PostQuitMessage(0); return 0; }
    return api.DefWindowProcW(hwnd, msg, wParam, lParam);
  }

  #pump() {
    while (api.PeekMessageW(this.msgBuf, 0, 0, 0, 1)) {
      const m = koffi.decode(this.msgBuf, MSG);
      api.TranslateMessage(this.msgBuf);
      api.DispatchMessageW(this.msgBuf);
      if (m.message === WM_DESTROY) break;
    }
  }

  #notify(action) {
    const icon = makeBadgeIcon(this.state, this.badge);
    if (icon) {
      if (this.hIcon) api.DestroyIcon(this.hIcon);
      this.hIcon = icon;
    }
    const data = Buffer.alloc(NID_SIZE);
    data.writeUInt32LE(NID_SIZE, NID_OFF.cbSize);
    data.writeBigUInt64LE(this.hwnd, NID_OFF.hWnd);
    data.writeUInt32LE(1, NID_OFF.uID);
    data.writeUInt32LE(NIF_MESSAGE | NIF_ICON | NIF_TIP, NID_OFF.uFlags);
    data.writeUInt32LE(WM_APP_TRAY, NID_OFF.uCallbackMessage);
    data.writeBigUInt64LE(this.hIcon, NID_OFF.hIcon);
    Buffer.from(`${this.tip.slice(0, 120)}\0`, 'utf16le').copy(data, NID_OFF.szTip, 0, 240);
    const ok = api.Shell_NotifyIconW(action, data);
    const err = ok ? 0 : api.GetLastError();
    if (!ok || action === NIM_ADD) {
      const line = `[${new Date().toISOString()}] Shell_NotifyIconW action=${action} hwnd=${this.hwnd} icon=${this.hIcon} ok=${ok} err=${err}\n`;
      try { require('fs').appendFileSync(require('path').join(require('os').homedir(), '.orbis', 'tray.log'), line); } catch {}
    }
    return !!ok;
  }

  setState(state, badge, tip) {
    this.state = state;
    this.badge = badge || '';
    if (tip !== undefined) this.tip = tip;
    if (this.hwnd) this.#notify(NIM_MODIFY);
  }

  setStatus(lines) {
    const next = lines || [];
    if (next.length === this.statusLines.length && next.every((l, i) => l === this.statusLines[i])) return;
    this.statusLines = next;
    if (!this.hwnd) return;
    api.SetDlgItemTextW(this.hwnd, ID_STATUS, lines[0] || '');
    api.SetDlgItemTextW(this.hwnd, ID_HOSTID, lines[1] || '');
    api.SetDlgItemTextW(this.hwnd, ID_PAIRCODE, lines[2] || '');
  }

  getPairCode() {
    const line = this.statusLines[2] || '';
    const m = line.match(/(?:分享码|配对码|sharecode)\s*[：:]\s*([A-Z0-9_-]{4,128})/i);
    return m ? m[1] : '';
  }

  copyPairCode() {
    const code = this.getPairCode();
    if (code) setClipboard(code);
  }

  /** 「生成配对链接」：调起本地端 orbis pair 生成新链接/JSON/二维码并弹面板展示。 */
  generatePairing() {
    if (this.onCopy) this.onCopy();
    else this.copyPairCode();
  }

  /** 展示本地端生成的配对二维码与链接（与配对内容 JSON 同源），供扫码/点开/复制。 */
  setPairingLink(link, json) {
    this.pairingLink = link || '';
    this.pairingJson = json || '';
    if (!this.hwnd) return;
    const linkHwnd = num(api.GetDlgItem(this.hwnd, ID_PAIRLINK));
    const linkBuf = Buffer.from(`${this.pairingLink}\0`, 'utf16le');
    api.SendMessageBuf(linkHwnd, 0x000C, 0, linkBuf); // WM_SETTEXT
    const icon = makeQrIcon(this.pairingJson);
    if (this.qrIcon) api.DestroyIcon(this.qrIcon);
    this.qrIcon = icon;
    api.SendMessageW(num(api.GetDlgItem(this.hwnd, ID_QR)), STM_SETIMAGE, IMAGE_ICON, this.qrIcon);
  }

  copyPairingLink() {
    if (this.pairingLink) setClipboard(this.pairingLink);
  }

  copyPairingJson() {
    if (this.pairingJson) setClipboard(this.pairingJson);
  }

  setLog(text) {
    const next = text || '';
    if (next === this.logText) return;
    this.logText = next;
    if (!this.hwnd) return;
    api.SetDlgItemTextW(this.hwnd, ID_LOG, text);
    api.SendMessageW(num(api.GetDlgItem(this.hwnd, ID_LOG)), EM_SETSEL, text.length, text.length);
  }

  /** 状态面板默认跟着右下角托盘图标弹出，不再固定在屏幕左上角 (120,100)。 */
  #placeNearTray() {
    // 进程是 DPI-unaware：GetSystemMetrics / GetCursorPos / MoveWindow 全部使用逻辑像素，
    // 而 Shell_NotifyIconGetRect 在 150% 缩放下返回物理像素，两者混用会把窗口算到屏幕中间。
    // 托盘图标固定在任务栏右下角，直接按逻辑屏幕右下角定位即可，无需跨坐标系。
    try {
      const wr = { left: 0, top: 0, right: 0, bottom: 0 };
      if (!api.GetWindowRect(this.hwnd, wr)) return;
      const w = wr.right - wr.left, h = wr.bottom - wr.top;
      const sw = api.GetSystemMetrics(0), sh = api.GetSystemMetrics(1);
      const x = Math.max(0, sw - w - 16);
      const y = Math.max(0, sh - h - 72); // 给任务栏留余量，避免底部按钮被裁
      api.MoveWindow(this.hwnd, x, y, w, h, true);
    } catch {}
  }

  show() {
    this.visible = true;
    this.#placeNearTray();
    const ok = api.ShowWindow(this.hwnd, SW_SHOW);
    // 偶发首次 ShowWindow 不生效，用 SW_RESTORE 兜底，确保面板真正可见。
    if (!api.IsWindowVisible(this.hwnd)) api.ShowWindow(this.hwnd, SW_RESTORE);
    // 前台锁会限制 SetForegroundWindow，面板改用 TOPMOST 确保不被聊天/IDE 窗口盖住。
    api.SetWindowPos(this.hwnd, -1n, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0040);
    api.SetForegroundWindow(this.hwnd);
    try {
      const wr = { left: 0, top: 0, right: 0, bottom: 0 };
      api.GetWindowRect(this.hwnd, wr);
      const visible = !!api.IsWindowVisible(this.hwnd);
      require('fs').appendFileSync(require('path').join(require('os').homedir(), '.orbis', 'tray.log'),
        `[${new Date().toISOString()}] show hwnd=${this.hwnd} ok=${ok} visible=${visible} rect=${wr.left},${wr.top},${wr.right},${wr.bottom}\n`);
    } catch {}
    this.onShow();
  }

  hide() {
    this.visible = false;
    if (this.hwnd) api.SetWindowPos(this.hwnd, -2n, 0, 0, 0, 0, 0x0001 | 0x0002);
    api.ShowWindow(this.hwnd, SW_HIDE);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.hwnd) {
      this.#notify(NIM_DELETE);
      api.DestroyWindow(this.hwnd);
      this.hwnd = 0;
    }
    if (this.qrIcon) { api.DestroyIcon(this.qrIcon); this.qrIcon = 0; }
    if (this.cbPtr) { koffi.unregister(this.cbPtr); this.cbPtr = 0; }
  }
}

/** 面板配对有效期文案直接跟随云端/本地端 TTL，避免调 TTL 后文案漂移。 */
function pairingTtlMinutes() {
  try {
    const src = require('fs').readFileSync(path.join(__dirname, '..', 'relay', 'server.js'), 'utf8');
    const m = src.match(/ORBIS_PAIRING_TTL_MS\s*\?\?\s*([\d_]+)/);
    if (m) return Number(m[1].replace(/_/g, '')) / 60000;
  } catch {}
  return 30;
}

function hideConsole() {
  try {
    const hwnd = num(user32.func('void* GetConsoleWindow()')());
    if (hwnd) api.ShowWindow(hwnd, 0);
  } catch {}
}

module.exports = { Win32Tray, makeBadgeIcon, makeQrIcon, setClipboard, hideConsole };
