# 手机端三条可行路径

原生 Orbis App 无法直连 WorkBuddy 站点（见 `FINDINGS.md`）。这是唯一卡点，三条路径任选其一。

## 方案 A：改 App 源码重编译（最彻底）

改动点（`RelayClient.kt`）：

1. **加鉴权头**：OkHttp 的 `Request.Builder()` 在 WS 和 HTTP 请求上都 `.addHeader("X-Share-Code", shareCode)`；
2. **配对二维码**：Host 端把 relayUrl 写成不含 sharecode 的 `wss://域名`，另附 sharecode 字段；App 扫码后读该字段；
3. 或更省事：让 relayUrl 携带一个自定义 scheme 参数，App 解析后重排 URL，把 `?sharecode=XXX` 放到 `/v1/device` 之后。

代价：
- Android：本机无 Android SDK，需安装（Android Studio 或 cmdline-tools + platform 34/35）；改完可编译出 APK 自装。
- iOS：源码在 `ios/`，Windows 无法编译，需 Mac + Xcode + TestFlight。
- 每次上游 Orbis 升级都要重新打补丁。

## 方案 B：Web 控制台（无需装 App，推荐先验证）

思路：不碰原生 App，自己写一个手机浏览器可开的控制台，走 WorkBuddy 站点的同源鉴权（URL query 带 sharecode 即可）。

- 控制台与 Relay 部署在同一个 WorkBuddy 应用下（同源），手机打开 `https://域名/?sharecode=XXX`，页面 JS 用同域 WebSocket 连 `/v1/device`，鉴权自动通过；
- 协议层复用 Orbis 的 `@orbis/protocol` 和 `@orbis/e2e`（npm 包或源码），实现配对、v2 帧收发、审批；
- 电脑端 Host 用改造版（`host/`），relayUrl 指向同一域名，WS 连接加 `X-Share-Code` 头。

代价：
- 要写手机端 Web UI（对话、审批、Diff 查看），工作量中等；
- 体验不如原生 App（无推送、无灵动岛），但功能闭环可达。
- 优点：两端都不用装第三方软件，符合"用 app 与电脑通信、不外接别的软件"的原始诉求（浏览器即入口）。

## 方案 C：放弃 WorkBuddy 中转（退回官方中继）

- 用 Orbis 官方 relay `wss://orbising.com/relay`，原生 App 和 Host 开箱即用，扫码配对。
- 满足"手机远程操控本机 Codex"，但不满足"用 WorkBuddy 云服务中转"。
- 代价：依赖第三方中继服务，且国内访问稳定性未知。

## 建议顺序

1. 先用方案 B 跑通端到端闭环（验证 Relay 改造 + Host 改造 + 手机控制）；
2. 若确实需要原生 App 体验，再按方案 A 装 Android SDK 编译；
3. 方案 C 作为兜底对照。
