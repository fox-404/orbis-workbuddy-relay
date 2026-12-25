# 原生 App 对接与自动直连

核对时间：2026-12-24 23:00
依据：`Orbis/android/app/src/main/java/com/orbising/orbis/` 与 `Orbis/packages/{e2e,host}/src/` 实际源码；完整补丁见 `app/patches/orbis-workbuddy-autoconnect.patch`。

## 1. 当前运行态

| 组件 | 状态 | 说明 |
| --- | --- | --- |
| 云端纯 Relay（固定站） | ✅ 在线 | `https://orbis-workbuddy-relay.app.workbuddy.host/?sharecode=B3PFOZ6IUG`，`/v1/diag` 带 `X-Share-Code: B3PFOZ6IUG` 返回 200；**此后不再更换域名或 sharecode** |
| 本机托盘界面/角标 | ✅ 已修复并就绪 | `tray/launcher.js` + `tray/win32-ui.js`，Win32 原生托盘 + 状态角标 + 状态面板，修复 `NOTIFYICONDATAW` 976→984 字节导致 `NIM_ADD E_FAIL` 的问题，`~/.orbis/tray.log` 记录 `ok=1` |
| 本机常驻 Host | ✅ 已连接 | `node tray/launcher.js` 自动拉起并守护，日志出现 `relay connected`，云端 `/v1/diag` 显示 `hosts:1` |
| App / Host 补丁 | ✅ 已落地 | 源码已改，TS 编译 0 错误；Kotlin 侧待 Android SDK 装好后打包 APK |

## 2. 自动直连是怎么实现的

App 上游本来就具备完整骨架，缺少的只是**网关凭证 `shareCode` 无法随配对落盘**。补齐后整条链路为：

1. **一次确认**：Host 启动带 `ORBIS_SHARE_CODE=B3PFOZ6IUG`，`HostPairingService.open()` 把 `shareCode` 写进 v2 二维码 payload（`shareCode` 为可选字段，普通 Relay 不带，完全向后兼容）。
2. **凭据落盘**：App 扫码 → `parsePairingQrV2()` 解析出 `shareCode` → `relay.pair(..., shareCode)` 发 `X-Share-Code` 拿 `deviceId` / `credential` → 配对确认后 `install(HostPairing(..., shareCode))` 写入 `hosts/pairings.json`。`HostPairing.credential()` 透传 `shareCode`，`DeviceCredential` 也带该字段。
3. **之后每次打开**：
   - `MainActivity.kt:410` `appearsPaired` 为真 → 直接进主界面，**不弹配对页**；
   - `RemoteViewModel.init` 从 `HostPairingStore` 恢复配对并 `install()`；
   - `HostConnection.init` 自动 `connect()`，`RelayClient.connect()` 的 WS `/v1/device` 自动带 `X-Share-Code`；
   - 断线由 `scheduleReconnect()` 500ms→30s 指数退避自动重连，重连同样带持久化的 `shareCode`，**全程无需用户再输分享码或重新扫码**。

两层鉴权各管一层，互不冲突：`X-Share-Code` 过 WorkBuddy 网关；`Authorization: Bearer <device.credential>` 与 X25519 + AES-GCM 过 Orbis Relay / E2E。

## 3. 已落地补丁清单

约定：二维码 payload 增加可选 `shareCode`，App 保存后对所有 Relay 请求统一发 `X-Share-Code` 头；Relay URL 仍保持干净域名，不放 sharecode。

### 3.1 Host / e2e（已编译，`tsc -b` 0 错误）

| 文件 | 改动 |
| --- | --- |
| `packages/e2e/src/qr.ts` | `PairingQrPayload` / `buildPairingQrPayload` / `decodePairingQrText` 增加 `shareCode?: string`，非空时写入与透传 |
| `packages/host/src/pairing.ts` | `open()` 从 `input.shareCode ?? process.env.ORBIS_SHARE_CODE` 填入二维码；另有 `requestPairingCode` 用 `X-Orbis-Credential` 头传凭证，避开网关覆写 `Authorization` |
| `packages/host/src/relay-client.ts` | WS `/v1/runtime` 带 `X-Share-Code` 头（此前已注入） |

### 3.2 Android App（4 个文件，5 处请求全覆盖）

| 文件 | 改动 |
| --- | --- |
| `QrPairing.kt` | `PairingQrV2` / `PairingQrV2Payload` 加 `val shareCode: String? = null`，`parsePairingQrV2` 透传 |
| `RelayClient.kt` | `DeviceCredential` 加 `shareCode`；新增 `Request.Builder.withShareCode()`；`pair()` / `revoke()` / `telemetryConsent()`(GET+PUT) / `connect()`(WS) 全部 5 处 `Request.Builder()` 自动带头 |
| `HostPairing.kt` | `HostPairing` 加 `shareCode`，`credential()` 透传给所有重连 |
| `RemoteViewModel.kt` | `migrateLegacyPairing()` 与 `pair()` 均把 `shareCode` 落入 `HostPairing` |

序列化兼容：新增字段均有默认值 `null`，旧版 `hosts/pairings.json` 与 `pi_remote_credentials` 可直接读取，不会破坏已有配对。

### 3.3 编译与实测状态（2026-12-25 更新）

- 上游基线：`WGooold/Orbis` main `4382389`（`PROTOCOL_VERSION=19`、Android `versionCode=68 / versionName=0.1.67`）。
- 补丁应用：`git apply` 可直接应用（补丁文件为 CRLF，若上游源码为 LF 需先转行尾）；`npx tsc -b` 0 错误，`gradle assembleDebug` 成功。
- 产物：工作区根目录 `Orbis-WorkBuddy-debug.apk`（打了本补丁的 debug APK）。
- **已完成一次配对后免重输自动直连实测**（见 `docs/TEST-RESULTS.md`）：本地纯 Relay + 强制 `X-Share-Code` 网关模拟下，二维码 `shareCode` 落盘、`POST /v1/pairings` 与 `WS /v1/device` 均自动带网关头且无 403；`am force-stop` 后重开 App 直接进主界面、不弹配对页。
- 固定站云端已启用云服务数据库持久化与应用层加密对话快照缓存（`/v1/diag` 返回 `storeMode:"cloud"`、`dialogCache.encrypted:true`），仅新增 `/v1/dialog-cache` 与探针字段，配对/E2E 协议未变，向后兼容。

## 4. 协调顺序

1. **固定云端站已上线**（2026-12-24 唯一一次迁移，此后不再更换）：`https://orbis-workbuddy-relay.app.workbuddy.host/v1/diag` 带 `X-Share-Code: B3PFOZ6IUG` 返回 200；
2. 启动 `node tray/launcher.js`：托盘角标转绿、Host 日志出现 `relay connected`；
3. 安装 `Orbis-WorkBuddy-debug.apk`，用新二维码扫码**一次**；
4. 验证：关闭 App 重开 → 直接进主界面、不弹配对页、状态角标绿色、能读历史会话并收发消息；再断网重连一次，确认无需重新配对。

## 5. 与 Web 控制台的关系

`bridge/` 的手机浏览器控制台已跑通全部核心功能（历史对话读取、新对话发起、聊天文本收发），不依赖 App 编译，作为 App 打包前的可用入口。两端共用同一个云端纯 Relay 和同一套 E2E 协议（protocolVersion 19），不会形成第二个公网入口。
