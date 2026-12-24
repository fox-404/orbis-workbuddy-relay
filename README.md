# Orbis × WorkBuddy 云服务中继改造

把 [WGooold/Orbis](https://github.com/WGooold/Orbis) 的中继换到 **WorkBuddy 云服务**：手机远程操控本机已配好中转站的 Codex 桌面端，无需同网络、不装 Tailscale/frp 等第三方软件。

上游 Orbis 为 MIT 许可；本项目保留改造代码与实测证据，不整体复制上游仓库（E2E/协议源码因互操作需要 vendored 到 `vendor/`，保留原许可）。

## 需求与方案

| 要求 | 实现 |
| --- | --- |
| 用 WorkBuddy 云服务中转、无需同网络 | 云端 Relay / 桥接部署为 WorkBuddy 站点（单端口 Node HTTP+WS，反代域名） |
| 手机与电脑通信、不外接别的软件 | 手机浏览器打开 Web 控制台；鉴权靠网关 sharecode cookie（浏览器自动保存 30 天），无需装 App、无需 Tailscale |
| 控制本机现有 Codex 桌面端 | 电脑端跑 Orbis Host（Node CLI，免编译），驱动已配中转站的 Codex Desktop |

原生 Orbis App 原样**无法**直连 WorkBuddy 站点（硬编码 URL 拼接 + 无自定义 header），完整分析见 [`docs/FINDINGS.md`](docs/FINDINGS.md)。现已完成 App + Host 补丁（`app/patches/`），二维码携带网关 `shareCode`，App 一次配对确认后持久保存、后续打开自动直连，详见 [`docs/APP-INTEGRATION.md`](docs/APP-INTEGRATION.md)。Web 控制台仍作为 App 打包前的可用入口。

## 架构

```
手机浏览器 ──HTTPS(带 sharecode cookie)──> WorkBuddy 站点
   │                                          │
   │                                   bridge/ 云端桥接
   │                                   (简单 HTTP API + 设备侧 E2E 客户端)
   │                                          │ WSS + Orbis E2E 协议 (v2.frame)
   │                                          ▼
   │                                   relay/ 云端 Relay（可选独立部署）
   │                                          │
   │                                          ▼
   │                                   电脑 Host (Orbis Node CLI)
   │                                          │
   └──────────────────────────────────────────┘
                                        本机 Codex Desktop
```

## 目录

| 目录 | 作用 | 验证状态 |
| --- | --- | --- |
| `probe/` | 最小 WebSocket 探针，复现 WorkBuddy 站点鉴权实测 | ✅ 已部署验证 |
| `relay/` | 裁剪版云端 Relay（配对 + v2 帧零知识转发 + 云服务持久化/内存降级） | ✅ 端到端冒烟测试通过 |
| `vendor/` | 从上游 vendored 的 E2E + protocol 源码（MIT），已修正 import 并可编译 | ✅ 编译 + 互操作测试通过 |
| `bridge/` | 云端桥接：设备侧 E2E 客户端 + 手机浏览器 HTTP API + Web 控制台 | ✅ 服务与协议核心验证；真机联调待完成 |
| `host/` | 电脑端 Host 配置与改造说明（relayUrl + `X-Share-Code` 头） | 配置说明齐全 |
| `tray/` | 本机轻量后台：Win32 原生托盘 + 状态角标 + 状态面板，双进程互保 + 开机自启 + 快捷方式 | ✅ 已安装就绪，launcher 约 55 MB + guard 约 47 MB |
| `docs/MAINTENANCE.md` | 常驻运行与维护要求（不关闭、异常自动恢复、快捷方式、云端恢复限制） | 已写入 |
| `app/patches/` | 原生 App + Host 自动直连补丁（二维码带 `shareCode`、5 处请求自动带 `X-Share-Code`） | ✅ 已落地，TS 编译 0 错误；APK 待 SDK 打包 |
| `docs/` | 实测证据、架构、手机端方案、App 对接与自动直连 | 完整 |

## 已验证的事实（详见 docs/FINDINGS.md）

1. WorkBuddy 站点可部署 Node WebSocket 服务，WSS 长连接 30 秒稳定。
2. 站点鉴权支持三种：`?sharecode=`、请求头 `X-Share-Code`、cookie `__wb_rsc`（`SameSite=None; Secure; 30天`）。**手机浏览器打开一次带 sharecode 的链接后 cookie 自动保存，后续同源请求自动带鉴权**——这是 Web 控制台方案的基石。
3. Relay 端到端：配对码 → 设备凭据 → 双端 WS 认证 → v2 加密帧转发，全部跑通。
4. Vendored E2E：配对接受 → MAC 验证 → pskRoot 一致 → HS 握手密钥一致 → 加密命令往返，全部跑通。
5. 原生 App 拼接 6 种 URL 变体全部 403，无解。

## 快速开始

### 1. 本地验证 Relay
```bash
cd relay && npm install
ORBIS_RUNTIME_CREDENTIAL=test-secret PORT=3000 node server.js
curl localhost:3000/healthz
```

### 2. 本地验证桥接服务
```bash
npm install               # 根目录：ws / zod / marked / typescript
npx tsc                   # 编译 vendor E2E 协议到 dist/
PORT=3000 node bridge/server.js
# 浏览器打开 http://localhost:3000/
```

### 3. 部署到 WorkBuddy 云服务
- 用站点发布工具部署 `bridge/`（语言 node，入口 `bridge/server.js`，需一并把 `dist/` 和 `node_modules` 依赖纳入——见 `docs/DEPLOY.md`）。
- 发布后得到 `https://域名/?sharecode=XXX`，手机打开这个链接即用控制台。
- 持久化：激活云服务，建表 SQL 见 `relay/README.md`；endpoint/key 通过环境变量注入。

## 完成度与边界（诚实说明）

- ✅ Relay、鉴权、E2E 密码学、桥接服务骨架均已实测跑通。
- ✅ **真机端到端已打通（2026-12-23）**：云端纯 Relay + 本机编译注入的 Orbis Host + 临时网页客户端，完整走通配对（`pair-request`/`pair-accept`）→ `device.authenticate` → HS1/2/3 握手 → 加密命令 `session.list` → 收到 `session.list.result`。Host 日志确认 `[debug] 收到 session.list` 并回包。
- ✅ **两项核心功能已实测通过（详见 `docs/TEST-RESULTS.md`）**：历史对话读取（`session.catalog.query` 读到 11 条真实 Codex 历史 + `session.activate` 恢复指定会话）、新对话发起（`session.activate` + `target.type: "new"` 创建真实会话）。
- ✅ **聊天文本收发已实测通过**：`runtime.command` + `user_message` 发出后，Codex 经中转站真实回复「收到」，完整 `turn.started` / `message.delta` / `message.finished` / `turn.finished` 事件流到达客户端；临时网页可直接输入文字发消息。
- 客户端已复用上游 `EnvelopeReassembler` 处理 `piece` 分片帧，避免大消息 AEAD 误判。
- ✅ **本机托盘界面与角标后台已安装就绪（2026-12-24）**：桌面 / 开始菜单 / Startup 三处 `Orbis Host.lnk` 快捷方式 + `orbis.ico` 图标；纯 Win32/GDI 实现（koffi 预编译插件），无 Electron/WebView/Qt，launcher 约 55 MB + guard 约 47 MB。角标按连接状态着色（绿=已连接、黄=重连中、红=离线），有活跃会话时显示数字；双击托盘或右键菜单打开状态面板。Host 退出 2s→30s 退避重启，主进程与 `guard.js` 互保（≤3s 拉回），登录自启；详细维护要求见 [`docs/MAINTENANCE.md`](docs/MAINTENANCE.md)。
- ✅ **固定云端站已上线并锁定（2026-12-24 23:31）**：`https://orbis-workbuddy-relay.app.workbuddy.host/?sharecode=B3PFOZ6IUG`（发布目录 `orbis-cloud-relay/`，`/v1/diag` 带 `X-Share-Code: B3PFOZ6IUG` 返回 200，Host `relay connected`）。旧站因客户端 5.13.2 升级后平台删除应用而迁移一次；**此后不再更换域名或 sharecode**，维护要求见 [`docs/MAINTENANCE.md`](docs/MAINTENANCE.md)。`/healthz` 的 200 仅为网关存活响应，不能用于判断站点可用。
- ✅ **原生 App 自动直连补丁已落地（2026-12-24）**：`shareCode` 随二维码进入 App 并落盘到 `hosts/pairings.json`，一次配对后每次打开直接进主界面、自动带 `X-Share-Code` 连接并重连，不再需要重新配对；详见 [`docs/APP-INTEGRATION.md`](docs/APP-INTEGRATION.md)。
- ⚠️ 手机 Web 控制台当前是最小可用版（贴二维码文本、发消息、看事件），未做推送/灵动岛等原生体验；Kotlin 补丁待 Android SDK 装好后编译 APK 与真机验证。
- 本项目是个人改造实验，非官方项目；上游升级后 vendored 协议需同步。

## 许可

改造代码 MIT；vendored 的 Orbis E2E/protocol 源码归上游作者所有（MIT），见各文件头注释与 `THIRD-PARTY-NOTICES.md`。
