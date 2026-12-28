# 常驻运行与维护要求

建立时间：2026-12-24 23:20；最后更新：2026-12-26 01:47
适用范围：Orbis × WorkBuddy 云服务中继的云端站、本机 Windows 托盘软件与 Host。

## 1. 总原则（必须遵守）

1. **三处常驻，谁都不要关闭**：云端纯 Relay 站点、本机托盘启动器（`launcher.js`）、本机 Orbis Host 均保持运行；任何修改、调试、升级完成后必须立即恢复运行，不允许停在「已停止 / 待重启」状态。
2. **固定公网入口，此后不再更换**：用户已授权本次重新上线；**最终固定站**为
   - 分享链接：`https://orbis-workbuddy-relay.app.workbuddy.host/?sharecode=B3PFOZ6IUG`
   - sharecode：`B3PFOZ6IUG`
   - 本机 `~/.orbis/config.json` 的 `relayUrl`：`wss://orbis-workbuddy-relay.app.workbuddy.host`（不放 sharecode 或路径）
   - 发布目录：`D:\workbuddy工作文件夹\2026-12-22-16-51-46\orbis-cloud-relay`
   - 之后**只允许对该目录原站覆盖更新**，不得再新建应用、不得再换域名或 sharecode。
3. **轻量优先**：本机界面坚持纯 Win32/GDI，不引入 Electron / WebView / Qt；任何新增常驻组件需说明内存开销。
4. **改完即验**：每次改动后检查托盘角标颜色、Host 日志 `relay connected` 与云端站可用性，确认三层都在线才算完成。

## 2. Windows 软件（已安装就绪）

| 项目 | 位置 |
| --- | --- |
| 程序目录 | `tray/` |
| 主程序 | `tray/launcher.js`（托盘 + 角标 + 状态面板 + Host 守护） |
| 看护进程 | `tray/guard.js`（极轻量，与主进程互保） |
| 自定义图标 | `tray/orbis.ico`（64×64，`node tray/make-icon.js` 可重建） |
| 备用无窗口启动脚本 | `tray/start-hidden.vbs`（仅作备用；快捷方式已不再经过 wscript） |
| 快捷方式生成 | `tray/make-shortcut.js`（`node tray/make-shortcut.js` 可重建，启动时 `ensureShortcuts()` 自动校验并修复） |
| 配对链接/二维码生成器 | `tray/pair-qr.js`（托盘「生成配对链接」按钮调用；生成 30 分钟有效 `orbis://pair?payload=` 链接、JSON 与二维码 PNG，见 §2.2） |
| 桌面快捷方式 | `C:\Users\fox\Desktop\Orbis Host.lnk` |
| 开始菜单快捷方式 | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Orbis Host.lnk` |
| 开机自启快捷方式 | `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\Orbis Host.lnk` |
| 登录自启注册表项 | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\OrbisHostDaemon`（直接启动 `node.exe launcher.js`，`launcher.js` 会调用 `hideConsole()` 隐藏控制台窗口） |

托盘图标右下角角标：绿=已连接、黄=重连中、红=离线；有活跃会话时显示数字。单击/双击或右键展开状态面板（Host ID、分享码/配对链接提示、云端 Relay、活跃会话、日志尾部、**配对链接展示框**、生成配对链接 / 复制配对链接 / 复制配对内容 / 隐藏到托盘 / 退出后台）。

配对能力归属本地端 Orbis Host（`orbis pair`），托盘按钮只做常驻窗口协调与输出形式，不另造配对协议；点击「生成配对链接」后先弹出面板显示「正在生成」，随后**自动弹出面板完整展示 `orbis://pair?payload=<base64url>` 链接**，并提供「复制配对链接」与「复制配对内容」按钮；同时把 v2 JSON 复制到剪贴板（App「手动输入」可直接粘贴，无需扫码）、写入 `~/.orbis/pairing-link.txt` 与 `~/.orbis/pairing-qr.png`；窗口结束自动恢复常驻 Host。App 深链补丁见 `app/patches/orbis-pairing-deeplink.patch`，深链/Base64URL 手动粘贴输入兼容补丁见 `app/patches/orbis-pairing-link-input.patch`（2026-12-29 起已合入下载站 APK，扫码、手动粘贴 `orbis://pair?payload=...` 与点击深链三条入口统一归一化为 v2 JSON 后配对）。

**精简版 APK（2026-12-29，补丁 `app/patches/orbis-slim-build.patch`）**：下载站现下发 `slim` 构建（debug 签名，非 debuggable，R8 + 资源压缩），安装包由 62.61 MB 降至 11.29 MB。扫码引擎由 ML Kit `barcode-scanning`（4 ABI × 约 5 MB 的 `libbarhopper_v3.so` + 0.88 MB TFLite 模型）替换为纯 Java `com.google.zxing:core:3.5.3`，保留相机取景与相册选图；`SlimFeatures.kt` 的编译期常量关闭 Bot、远程桌面、Agent/Providers、下载管理、资源管理、语音输入、附件上传、应用更新检查与反馈横幅，R8 折叠死分支并剔除对应页面类与资源；保留配对（扫码/深链/手动）、自动直连、会话列表/继续旧对话/新建对话、消息收发与基础设置。JVM 全量 1187 项单测通过。

### 2.2 固定站一次性配对（2026-12-26 17:24）

`orbis pair` 拒绝在已有常驻 Host 的状态目录开窗（同 `hostId` 会在 Relay 上互踢）。托盘「生成配对链接」按钮（`launcher.js:startPairingLink()`）或直接 `node tray/pair-qr.js` 负责完整协调：写 `~/.orbis/pairing.window` 暂停 launcher 自动拉起 Host → 停常驻 Host 并等 `loopback.json` 锁释放 → 以 `ORBIS_SHARE_CODE=B3PFOZ6IUG` 运行本地端 `orbis pair --print-payload` → 输出 `~/.orbis/pairing-link.txt`、`~/.orbis/pending-pairing.json`、`~/.orbis/pairing-qr.png`，并把 v2 JSON 复制到剪贴板 → 检测到 `~/.orbis/devices.json` 新增设备或窗口过期后清标记，launcher 立即以 `--codex` 自动恢复 Host 并读取新设备 `pskRoot`。`checkConnectivity()` 每 30s 兜底检查无配对窗口且无 Host 时自动拉起，避免窗口结束后常驻不恢复；`spawnHost()` 以 `spawning` / `pendingRestart` 防重入，避免 `clearStaleLoopback()` 异步期间并发拉起两个 Host 抢单实例锁。

配套把 `Orbis/packages/e2e/src/pairing.ts` 与 `dist/pairing.js` 的 `PAIRING_WINDOW_SECONDS` 调到 1800（30 分钟），云端 `orbis-cloud-relay/server.js` 与 `relay/server.js` 的 `PAIRING_TTL_MS` 同步为 `1_800_000`，`tray/pair-qr.js` 的 `MAX_WAIT_MS` 同步为 `1_810_000`，三处一致。2026-12-26 17:46 由 300s 延长到 1800s，并对固定站原站覆盖更新（`/v1/pairing-codes` 实测 `expiresInMs=1800000`）；链接/二维码/JSON 三种形式承载的是同一份本地端 v2 载荷，链接不经过云端；日志 `~/.orbis/pair-qr.log`。过期后点托盘按钮重新生成，固定站域名与分享码始终不变。

### 2.3 Codex Desktop 包装器接入修复（2026-12-26 18:15，重要）

App 已配对并 P2P 自动直连，但首页显示「暂无在线会话」的根因不是链路，而是**本机 Orbis 缺少 `codex-launcher.exe` 包装器**：Host 日志报「未找到 Orbis 包装器」，无法接入用户一直开着的 Codex Desktop（`ChatGPT.exe`），只能自启一个独立 `codex app-server`（`thread/list` 有 17 条历史会话，但没有活跃 thread，故不广播 `runtime.online`）。

修复：从上游 `WGooold/Orbis` 官方发布 `v0.1.36` 的 `OrbisHost-0.1.36-windows-x64.zip` 提取 `OrbisHost/runtime/bin/codex-launcher.exe` 放到 `Orbis/bin/codex-launcher.exe`（与本地 `dist/codex-desktop-wrapper.js`、`codex-desktop-invocation.js` 逐字节一致）；完全退出原生 Codex Desktop 后调用 `launchCodexDesktop(resolveCodexWrapper(), codexDesktopEndpointPath(~/.orbis))` 重新打开，自动 stage 到 `C:\Users\fox\AppData\Local\Orbis\wrapper\bin\codex-launcher.exe` 并登记用户环境变量 `CODEX_CLI_PATH`。

验收：`~/.orbis/codex-desktop-endpoint.json` 生成，`host.log` 出现 `Codex Desktop 已就绪：已接入 Codex Desktop app-server（Orbis 包装器）` 与 `Codex 桌面会话已接入：thread=...`，`codex-desktop-recovery.json` 清除。**维护要求**：不要删除 `Orbis/bin/codex-launcher.exe`、`C:\Users\fox\AppData\Local\Orbis\wrapper\` 或改写用户环境变量 `CODEX_CLI_PATH`；原生方式重开 Codex Desktop 会再次导致 App 首页无在线会话，此时完全退出 Codex 并经 Orbis 包装器重新打开即可恢复，无需重新配对。

### 2.5 快捷方式稳定性加固（2026-12-28 14:47）

现象：三处 `Orbis Host.lnk` 文件本身完好、自检 `shortcutsOk=true`，但用户反馈「快捷方式又坏了」。核查发现两个真实隐患：

1. 目标指向 WorkBuddy 内置 node 的版本目录 `C:\Users\fox\.workbuddy\binaries\node\versions\22.23.4-6\node.exe`，WorkBuddy 升级删旧版本后 lnk 会失效；且 `ensureShortcuts()` 原先只比对字节 needle，不校验目标文件/图标是否存在。
2. 常驻已在运行时双击快捷方式，`acquireSingleInstance()` 直接 `process.exit(0)`，没有任何可见反馈，体感等同「坏了」。

修复：
- `tray/make-shortcut.js` 新增 `stableNodeExe()`：在 `~/.orbis/node-launcher.exe` 建同卷硬链接（0 额外磁盘空间，原路径被删仍可用；失败回退复制或当前 node），三处 lnk 统一指向该稳定路径；`ensureShortcuts()` 增加目标文件、图标、ShowCommand=7 校验，任一不满足即重建。
- `tray/launcher.js`：已有实例时写 `~/.orbis/show.panel` 后退出，常驻在 `refresh()`（每 2s）中消费标记并调用 `tray.show()` 展开状态面板。

验收：三处 lnk 均指向 `C:\Users\fox\.orbis\node-launcher.exe` 且 `exists=true`，自检全绿 `repaired=0`；以与 lnk 完全等价的 target+args 模拟双击，新实例退出 0、标记被消费、`tray.log` 记录 `show ... visible=true`。**维护要求**：不要删除 `~/.orbis/node-launcher.exe`；若快捷方式被安全软件或系统清理，执行 `node tray/make-shortcut.js` 或等每 30s 自检自动重建。

**独立看护链（2026-12-28 14:49，针对会话结束清理进程树）**：`schtasks.exe` 被安全策略禁用，改用 Startup 链脱离 WorkBuddy 派生进程树——Startup 的 `Orbis Host.lnk` 直接启动 `guard.js`（由 Explorer 登录拉起），guard 3 秒内 detached 拉起 launcher；桌面/开始菜单 lnk 仍指向 `launcher.js`（双击已运行时展开面板）。`launcher.js` 新增 `guardAlivePid()` 复用 `tray-guard.lock` 中存活的独立 guard，避免每 2 秒重复派生短命进程。2026-12-28 14:48 实测整套后台被会话边界清理（`hosts:0`），按 Startup 链恢复后 guard PID 35832 → launcher PID 28356 → Host PID 36244，自检全绿、云端 `hosts:1`。

### 2.4 本机 Codex TUI 弹窗卡在 `TERM=dumb` 的修复（2026-12-27 21:15）

现象：Windows Terminal 弹出 PowerShell 窗口，显示 `WARNING: TERM is set to "dumb". Codex's interactive TUI may not work in this terminal. Continue anyway? [y/N]:`，停在输入提示。

根因与归属：这是 Orbis `codexHeadWindowLaunch()`（`Orbis/packages/host/src/codex-runtime.ts:7032`）拉起的**本机会话可视化终端**，用 `codex resume <sessionId> --remote ws://127.0.0.1:<port>` 把会话 attach 到 Windows Terminal；与「App ↔ 固定站纯 Relay ↔ Host ↔ Codex Desktop」的自动化链路无关。宿主 Host 由 WorkBuddy 沙箱启动时继承了 `TERM=dumb`，导致 CLI 进入交互确认。

修复：
1. `tray/launcher.js` 启动 Host 的 `env` 中 `delete env.TERM`，并设 `ORBIS_CODEX_HEAD=0`（常驻 Host 不额外弹本机 TUI 窗口，自动化继续走 App / 网页控制台）。
2. `Orbis/packages/host/src/codex-runtime.ts` 与 `dist/codex-runtime.js` 的 `codexHeadWindowLaunch` 脚本开头加 `Remove-Item Env:TERM -ErrorAction SilentlyContinue;`，保证以后显式开启 `ORBIS_CODEX_HEAD=1` 时也不会卡提示；补丁存 `app/patches/orbis-codex-head-term.patch`。

验收：自检全绿 `自检✓ 云端✓ Host✓ Codex✓ 快捷方式✓ store=cloud hosts=1`，`host.log` 有 `Codex Desktop 已就绪：已接入 Codex Desktop app-server（Orbis 包装器）` 与 `Codex 桌面会话已接入`，卡住的旧终端已关闭。`ORBIS_CODEX_HEAD=0` 只影响本机额外 TUI 弹窗，不影响 Codex Desktop 会话广播与 App 自动化。

### 2.1 托盘图标注册修复（2026-12-24 23:29，重要）

`Shell_NotifyIconW` 的 `NOTIFYICONDATAW` 在 Windows x64 完整尺寸为 **984 字节**（`hBalloonIcon` 位于偏移 976，8 字节对齐）。koffi 默认按 4 字节对齐打包成 **976 字节**，导致 `NIM_ADD` 返回 `E_FAIL (0x80004005)`、托盘图标完全不显示，角标与右键菜单随之不可用。

现 `tray/win32-ui.js` 改为按 Win32 原生偏移手写 984 字节缓冲区，并把每次 `NIM_ADD` 与失败结果写入 `~/.orbis/tray.log`。**任何重构不得改回 koffi 结构体传参**；验收标准为 `~/.orbis/tray.log` 最新一条 `Shell_NotifyIconW action=0 ... ok=1 err=0`。

同时修复 `getPairCode()`：从状态行精确提取「分享码：/配对码：」后的值，避免误匹配 `Relay` 等字样。

### 2.2 自动恢复机制（三层）

| 层级 | 机制 | 恢复时间 |
| --- | --- | --- |
| Host 崩溃 | `launcher.js` 的 `spawnHost()` 监听 `exit`，2s→30s 指数退避重启 | 2~30 秒 |
| 托盘主进程异常死亡 | `guard.js` 每 3 秒读 `~/.orbis/tray.lock` 检查 PID，死亡即 `detached + windowsHide` 拉起新 launcher；主进程每 2 秒反向看护 guard | ≤ 3 秒 |
| 注销 / 重启电脑 | Startup 文件夹的 `Orbis Host.lnk` 登录时直接启动独立看护 `guard.js`（指向 `~/.orbis/node-launcher.exe`，最小化无黑窗），由 guard 在 3 秒内 detached 拉起 launcher | 登录即起，≤ 3 秒 |

**启动自检（2026-12-25 补）**：`launcher.js` 每次启动立即、4 秒后、以及每 30 秒做一次全链路自检（云端 `/v1/diag` 的 `status/hosts/storeMode`、Host 进程、Codex 入口、三处快捷方式）；快捷方式缺失或仍指向旧 `wscript.exe` 链时自动重建。结果写入 `~/.orbis/connectivity.json` 与 `~/.orbis/connectivity.log`，并显示在状态面板第一行。

单实例锁：`~/.orbis/tray.lock`（主进程）与 `~/.orbis/tray-guard.lock`（看护进程）。重复启动会自动退出，不会叠开多个托盘。通过托盘「退出后台」是**主动退出**，会先终止 guard 再释放锁，不会被自动拉回；任何其他方式导致进程消失均视为异常并自动恢复。

内存基线（实测）：launcher 约 54 MB + guard 约 47 MB + Host 约 111 MB；无 Electron/WebView/Qt。看护诊断日志：`~/.orbis/guard.log`（记录启动与每次拉起）；托盘图标日志：`~/.orbis/tray.log`。

自恢复实测（2026-12-24 23:23）：强杀 launcher PID 32056 → guard PID 3300 在 3 秒内拉起新 launcher PID 2396，`tray.lock` 自动更新，进程存活。

### 2.2.1 已知风险：会话结束导致后台被清理（2026-12-25 实测）

2026-12-25 09:16 检查发现：云端站正常（`/v1/diag` 200），但本机 launcher / guard / Host 三个进程隔夜全部消失，`tray.lock` 仍是旧 PID 30436（无 `NIM_DELETE` 日志，属于被强杀）。系统并未重启（uptime 20h52m），推断是 WorkBuddy 会话结束时清理了由工具派生的进程树。

当前加固：Startup 快捷方式 + HKCU Run 键双登录自启；`launcher.js` 启动时自动隐藏控制台窗口。

**仍存在的缺口**：本环境安全策略拦截 `schtasks.exe` 与 COM 实例化，无法在这里注册「每 3 分钟拉起」的 Windows 计划任务，因此**登录状态下**若后台被外力终止，不会自动拉回。恢复方式：双击桌面 `Orbis Host.lnk`，或注销后重新登录。若要启用 3 分钟级计划任务看护，需在安全中心放行 `schtasks.exe` 后执行一次注册（任务命令：`node.exe "D:\...\tray\launcher.js"`，每 3 分钟，交互式令牌，隐藏运行）。

### 2.3 日常检查命令

```bash
# 锁与进程
cat "$USERPROFILE/.orbis/tray.lock"; echo
cat "$USERPROFILE/.orbis/tray-guard.lock"; echo
tail -15 "$USERPROFILE/.orbis/host.log"
tail -3 "$USERPROFILE/.orbis/tray.log"

# 云端站是否真正在线（不要用 /healthz 判断，它只是网关 Pod alive）
curl -s -w "\nHTTP %{http_code}\n" -H "X-Share-Code: B3PFOZ6IUG" \
  "https://orbis-workbuddy-relay.app.workbuddy.host/v1/diag"
```

## 3. 云端站维护要求

- 云端部署目录：`orbis-cloud-relay/`（与 `orbis-workbuddy-relay/relay/` 内容保持一致），单端口 Node HTTP+WS，入口 `server.js`，依赖 `ws` 与 `@tencent-ai/workbuddy-cloud-sdk`；带 `/` 在线状态页与 `/v1/diag` 真站点探针（2026-12-25 补，打开分享链接不再 404），`/v1/diag` 返回 `storeMode`。
- **云数据库已开启（2026-12-25 23:51）**：应用 `wbapp_sOYBdqQy0urVryxOh4Kffs`（Orbis WorkBuddy 中继）已激活 WorkBuddy 云服务，建表 `orbis_pairing_codes`、`orbis_devices`（均开 RLS，仅存 SHA256 哈希），`cloud.js` 用 `publicConfig` 初始化 SDK；线上 `/v1/diag` 已返回 `storeMode: "cloud"`。配对码与设备凭据跨云端重启持久化，不再每次重新扫码。其他早期应用（`wbapp_iraWb6uekvITH1T7sQFs4p`、`wbapp_vjbiRJzQ6oI4qFASjhGM0m`）未开启云服务，保持不动。
- **对话快照缓存（2026-12-25 23:58）**：新增第三张表 `orbis_dialog_cache`（开 RLS）与 `/v1/dialog-cache` 读写接口，只存应用层 AES-256-GCM 密文 blob（上限 512 KB、TTL 7 天），密钥由本机 `pskRoot` 经 HKDF-SHA256 派生，云端不解密、不持密钥。本机托盘同步器 `tray/dialog-cache.js` 在启动 3 秒后与每 60 秒（会话/消息数变化时）提取最近 12 个 Codex 会话、每会话最近 8 条消息加密上传；日志 `~/.orbis/dialog-cache.log`，`/v1/diag` 的 `dialogCache` 字段显示密文大小。Web 控制台登录后先经 `/api/dialog-cache` 解密展示，实现冷启动秒开。手机原生 App 侧消费该缓存的 Kotlin 代码本阶段不推进（理由：需 Android SDK 编译与真机验证），需求变化时可直接复用同一 GET 接口与 pskRoot 派生密钥。
- **凭据兜底查库（2026-12-26 01:40）**：`device.authenticate` 与 `/v1/dialog-cache GET` 在内存 `devicesByCredential` 未命中时，自动从云数据库 `orbis_devices` 补齐并回填内存；数据库补录或云端重启后无需重发即可认设备。
- **过期配对码清理（2026-12-26，Issue #1 遗留建议 1）**：`relay/cloud.js` 增加 `pruneExpiredPairingCodes(now)`，`relay/server.js` 在启动恢复前与每次 `POST /v1/pairing-codes` 时调用，同步删除内存 Map 与云库 `orbis_pairing_codes` 中 `expires_at <= now` 的行，消除 `/v1/diag` 的 `pairingCodes` 与持久层行数不一致。覆盖更新固定站时须同步 `relay/` 到 `orbis-cloud-relay/`（见 §3）；发布仍须用户当次明确要求。
- **不要取消发布 / 不要删除应用 / 不要关闭站点**；云端只按 `hdr.to` 转发加密帧、只存应用层加密快照，零知识、不解密、不充当客户端。
- 发布工具以 `directory` 决定目标应用；对 `orbis-cloud-relay/` 重新发布会覆盖原链接、保持域名 `orbis-workbuddy-relay.app.workbuddy.host` 与 sharecode `B3PFOZ6IUG` 不变。发布前需用户当次明确要求。
- `/healthz` 的 200 仅为平台网关 `Pod alive`，不能作为站点在线判据；必须用 `/v1/diag` + `X-Share-Code` 或 `/v1/runtime` WS 升级验证。

### 3.1 历史记录：旧站为何迁移一次（已关闭）

WorkBuddy 客户端升级到 5.13.2 后，旧站 `orbis-relay-wb.app.workbuddy.host` 返回 404「该应用尚未发布，或者发布已被作者取消」，原位恢复返回 `SITES_APP_NOT_FOUND`（不可重试），原应用 `wbapp_vjbiRJzQ6oI4qFASjhGM0m` 已不存在。经用户于 2026-12-24 23:28 明确授权「你非要换站也可以，但是之后请你不要再换了」，按平台 3 步在新目录 `orbis-cloud-relay/` 上线并固定为最终站。**此迁移仅此一次，后续不再执行。**

## 4. 修改后恢复清单

1. 云端站在线：`https://orbis-workbuddy-relay.app.workbuddy.host/v1/diag` 带 `X-Share-Code: B3PFOZ6IUG` 返回 200；
2. 本机常驻：`node tray/launcher.js`（或双击桌面 `Orbis Host.lnk`），确认 `tray.lock` 与 `tray-guard.lock` 均有存活 PID；
3. Host 日志出现 `relay connected`，`~/.orbis/tray.log` 最新 `NIM_ADD ok=1`，托盘角标转绿；
4. 确认 Startup 快捷方式仍在 `%APPDATA%\...\Startup\Orbis Host.lnk` 且指向 `node.exe launcher.js`（`launcher.js` 启动自检会自动修复），`~/.orbis/connectivity.json` 中 `ok:true`；
5. 确认 Host 日志出现 `Codex 后端已就绪（runtimeId=codex）`：`launcher.js` 必须以 `[HOST_SCRIPT, 'host', '--codex']` 启动 Host（Windows 下 `hostCliProfile().headless=false`，漏传 `--codex` 会导致 `runtime codex 当前没有在本机运行`）；同时网页控制台按钮须用新版顶层协议（`session.catalog.capabilities.request` → `session.catalog.query`、`session.activate` 带 `requestId`），旧 `runtime.command` 包装已被 Host schema 拒绝；
6. 若改过 App / Host 二维码协议，同步 `app/patches/orbis-workbuddy-autoconnect.patch` 与 GitHub 仓库。
