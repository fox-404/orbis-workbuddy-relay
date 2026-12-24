# 原生 App 对接协调清单

核对时间：2026-12-24
依据：`Orbis/android/app/src/main/java/com/orbising/orbis/RelayClient.kt`、`QrPairing.kt`、`Orbis/packages/e2e/src/qr.ts` 源码，以及 `docs/FINDINGS.md` 实测记录。

## 1. 当前运行态（2026-12-24 核查）

| 组件 | 状态 | 说明 |
| --- | --- | --- |
| 云端纯 Relay | ⚠ 链接失效 | 2026-12-24 WorkBuddy 客户端升级到 5.13.2 后，原站点 `/v1/runtime` WS 与 `/v1/diag` 均返回 404「该应用尚未发布，或者发布已被作者取消」；`/healthz` 的 200 是平台网关自身的 `Pod alive`，不代表站点存活。需重新部署并同步新 sharecode |
| WorkBuddy 客户端 | 5.13.2 | 今天可见的客户端版本 |
| 本机常驻 Host | ⏹ 已停止 | 原链接失效后持续 404 重连；托盘后台已按 2s→30s 退避守护，现等待新云端链接 |
| 本机托盘界面/角标 | ✅ 已就绪 | `tray/launcher.js` + `tray/win32-ui.js`，Win32 原生托盘 + 状态角标 + 状态面板，启动器常驻内存约 53 MB，无 Electron/WebView/Qt |
| 临时网页桥接 | ⏹ 已停止 | `localhost:3000` 无监听 |
| 项目代码 | 今日新增 | 新增 App 对接清单与轻量托盘后台 |

Host 日志显示 12-24 凌晨出现多次 `socket_close 1006` → `relay reconnecting` → `relay connected`，属 WorkBuddy 站点长连接周期性重连，Host 侧自动恢复机制有效；该现象与 App 对接无冲突，但 App 侧也需保留断线重连。

## 2. 对接卡点（源码依据）

WorkBuddy 站点反代层只接受三种鉴权：`?sharecode=`（必须出现在路径之后）、`X-Share-Code` 请求头、`__wb_rsc` cookie。网关同时覆写 `Authorization` 头。

原生 Orbis App 侧现状：

- `RelayClient.kt:416`：`Request.Builder().url("${device.relayUrl.trimEnd('/')}/v1/device").build()` —— 无自定义头；
- `RelayClient.kt:320-323`：`POST ${relayUrl.toHttpBase()}/v1/pairings` —— 无自定义头；
- `RelayClient.kt:343`、`356`、`375`：`revoke` / `telemetryConsent` 同样无自定义头；
- `QrPairing.kt:72-76`（v1 payload）、`QrPairing.kt:97-106`（v2 payload）：只含 `relayUrl`、`code` 等字段，无 sharecode 字段；
- `RelayClient.kt:70-74`：`DeviceCredential(relayUrl, deviceId, credential)` 不持久化 sharecode。

App 不做改动时，Relay URL 无论带不带 `?sharecode=`，拼上 `/v1/device` 后都过不了网关（`FINDINGS.md` §3 六变体实测）。这是两端鉴权设计的结构性差异，不是配置问题；补齐下面的「二维码带 sharecode + App 发头」即可对齐。

## 3. 最小协调改动（两端各一处协议约定）

约定：二维码 payload 增加可选字段 `shareCode`，App 保存后对所有 Relay 请求统一发 `X-Share-Code` 头。Relay URL 仍保持干净域名，不放 sharecode。

### 3.1 Host 端（生成二维码）

- `Orbis/packages/e2e/src/qr.ts`：`PairingQrPayload` 与 `buildPairingQrPayload` / `decodePairingQrText` 增加 `shareCode?: string`；
- `Orbis/packages/host/src/pairing.ts`：构造二维码时从 `process.env.ORBIS_SHARE_CODE` 填入 `shareCode`；
- 二维码 v2 携带 E2E 材料（`hostPub` / `psk`），App 扫码走 v2 流程，无需额外配对步骤。

Host 端另两处补丁已在 `host/patch/X-Share-Code.md` 记录并注入本机：WS 与 HTTP 加 `X-Share-Code` 头，凭证走 `X-Orbis-Credential` 头。

### 3.2 Android App 端（4 个文件）

| 文件 | 改动 |
| --- | --- |
| `QrPairing.kt` | `PairingQrV2Payload` / `PairingQrV2` 增加 `val shareCode: String? = null`，解析后透传；v1 同步兼容 |
| `RelayClient.kt:70` | `DeviceCredential` 增加 `val shareCode: String? = null`（`CredentialStore` 的 JSON 序列化天然兼容旧凭据） |
| `RelayClient.kt:314-339` | `pair()` 的 `Request.Builder()` 在 `shareCode` 非空时 `.header("X-Share-Code", shareCode)`，返回 `DeviceCredential(..., shareCode)` |
| `RelayClient.kt:416` / `343` / `356` / `375` | `connect()`、`revoke()`、`telemetryConsent()` 同样按 `device.shareCode` 加 `X-Share-Code` 头 |

Auth 头保持不变：`Authorization: Bearer <device.credential>` 是 Orbis 设备凭据，与网关的 `X-Share-Code` 各管一层，不冲突。

### 3.3 编译前提

- 本机已有 JDK 17（`JAVA_HOME=C:\Users\fox\AppData\Local\Programs\Microsoft\jdk-17.0.10.7-hotspot\`）；
- 当前无 `ANDROID_HOME` / `ANDROID_SDK_ROOT`，需安装 Android cmdline-tools + platform 35 + build-tools，之后 `cd Orbis/android && ./gradlew assembleDebug` 产出 APK；
- iOS 端源码在 `Orbis/ios/`，Windows 无法编译，需 macOS + Xcode。

## 4. 协调顺序

1. **恢复云端链路**：重新部署 `relay/` 到 WorkBuddy 云服务，拿到新域名与 sharecode，写入 `~/.orbis/config.json` 的 `relayUrl` 与 `shareCode`；然后启动 `node tray/launcher.js`（托盘启动器自动读取该配置并守护 Host），确认托盘角标转绿、Host 日志出现 `relay connected`；
2. **准备 Android 构建环境**：安装 SDK 后先原样编译一次上游 App，确认基线可构建；
3. **应用 3.2 补丁并打包**：用同一 sharecode 扫码配对，验证 `/v1/pairings` 201、`/v1/device` WS OPEN、`device.ready`、HS1/2/3、加密 `session.list` 往返；
4. **上游升级时的同步**：Orbis 上游若改二维码 schema 或 `RelayClient.kt` 请求构造，需重新套用本清单对应补丁（本阶段采用补丁文件而非 fork，复评条件：上游提供官方自定义鉴权头或 WorkBuddy 网关新增鉴权方式）。

## 5. 与 Web 控制台的关系

`bridge/` 的手机浏览器控制台已跑通全部核心功能（历史对话读取、新对话发起、聊天文本收发），不依赖 App 编译，作为 App 补丁完成前的可用入口。两端共用同一个云端纯 Relay 和同一套 E2E 协议（protocolVersion 19），不会形成第二个公网入口。
