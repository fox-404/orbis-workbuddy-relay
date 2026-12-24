# Orbis × WorkBuddy 云服务中继改造

把 [WGooold/Orbis](https://github.com/WGooold/Orbis) 的中继换到 **WorkBuddy 云服务**：手机远程操控本机已配好中转站的 Codex 桌面端，无需同网络、不装 Tailscale/frp 等第三方软件。

上游 Orbis 为 MIT 许可；本项目保留改造代码与实测证据，不整体复制上游仓库（E2E/协议源码因互操作需要 vendored 到 `vendor/`，保留原许可）。

## 需求与方案

| 要求 | 实现 |
| --- | --- |
| 用 WorkBuddy 云服务中转、无需同网络 | **单个** WorkBuddy 应用 = 单端口 Node HTTP+WS，同时提供 Relay 与手机 Web 控制台，一个域名一个 sharecode |
| 手机与电脑通信、不外接别的软件 | 两条路径：① 原生 Android App（打 `android-app/` 补丁，带 `X-Share-Code` 头直连云端 Relay）；② 手机浏览器打开 Web 控制台，网关 sharecode + 应用内登录会话。均无需 Tailscale/frp |
| 控制台登录与配对密码 | **配对驱动的动态强密码**：首次配对无需密码，配对成功后生成 16 位强密码（`XXXX-XXXX-XXXX-XXXX`，仅展示一次）；此后它既是控制台登录密码，也是下一次配对密码，每次配对成功即轮换并作废旧会话。Relay `/v1/pairings` 强制校验 |
| 控制本机现有 Codex 桌面端 | 电脑端跑 Orbis Host（Node CLI，免编译），驱动已配中转站的 Codex Desktop |

上游原生 Orbis App 未改造时**无法**直连 WorkBuddy 站点（硬编码 URL 拼接 + 无自定义 header），原始分析见 [`docs/FINDINGS.md`](docs/FINDINGS.md)。现已按方案 A 补齐最小 Android 补丁，原生 App 与 Web 控制台两种手机端均可用。

## 架构

```
                     同一个 WorkBuddy 应用（一个域名 + 一个 sharecode）
                                    root server.js
                 ┌────────────────────────┴────────────────────────┐
                 │                                                 │
     bridge/ Web 控制台                                    relay/ 云端 Relay
  /、/api/* + 设备侧 E2E 客户端          ←进程内直连→      /v1/pairing-codes、/v1/pairings
  手机浏览器(__wb_rsc + orbis_session cookie)             /v1/runtime、/v1/device (WSS)
                                                                    ▲
  手机原生 App(X-Share-Code 头) ─────────── WSS ─────────────────────┤
  电脑 Orbis Host(X-Share-Code 头) ──────── WSS ─────────────────────┘
                                                                    │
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
| `android-app/` | 原生 Android App 最小鉴权补丁（Kotlin + 一键应用脚本 + 构建说明） | APK 构建成功，联调见 `docs/ANDROID-TEST.md` |
| `docs/` | 实测证据、架构、手机端方案 | 完整 |

## 已验证的事实（详见 docs/FINDINGS.md）

1. WorkBuddy 站点可部署 Node WebSocket 服务，WSS 长连接 30 秒稳定。
2. 站点鉴权支持三种：`?sharecode=`、请求头 `X-Share-Code`、cookie `__wb_rsc`（`SameSite=None; Secure; 30天`）。**手机浏览器打开一次带 sharecode 的链接后 cookie 自动保存，后续同源请求自动带鉴权**——这是 Web 控制台方案的基石。
3. Relay 端到端：配对码 → 设备凭据 → 双端 WS 认证 → v2 加密帧转发，全部跑通。
4. Vendored E2E：配对接受 → MAC 验证 → pskRoot 一致 → HS 握手密钥一致 → 加密命令往返，全部跑通。
5. 未改造的原生 App 拼接 6 种 URL 变体全部 403；通过 `android-app/` 补丁注入 `X-Share-Code` 头后已解决。

## 快速开始

### 1. 本地验证 Relay
```bash
cd relay && npm install
ORBIS_RUNTIME_CREDENTIAL=test-secret PORT=3000 node server.js
curl localhost:3000/healthz
```

### 2. 本地验证合并服务（Relay + 控制台）
```bash
npm install               # 根目录：ws / zod / marked / typescript
npx tsc                   # 编译 vendor E2E 协议到 lib/
PORT=3000 node server.js
# 浏览器打开 http://localhost:3000/，/healthz 与 /v1/* 同端口提供
```

### 3. 部署到 WorkBuddy 云服务（单应用）
- 用站点发布工具部署项目根目录（语言 node，入口 `node server.js`，需一并把 `lib/` 纳入——见 `docs/DEPLOY.md`）。
- 发布后得到 `https://域名/?sharecode=XXX`，手机打开这个链接即用控制台；原生 App 与电脑 Host 填同一个 sharecode，不要另建独立 Relay 应用。
- 持久化：激活云服务，建表 SQL 见 `relay/README.md`；endpoint/key 通过环境变量注入。

### 4. 登录与配对密码（动态强密码）
信任根是「完成一次配对」，不在代码或配置文件里写死任何口令：

1. **首次配对**：控制台尚无密码，打开页面后直接粘贴电脑端 `orbis pair` 的二维码 JSON 完成配对，无需输入密码。
2. **生成密码**：配对成功瞬间 `auth.js` 生成 16 位强密码（`XXXX-XXXX-XXXX-XXXX`，仅此一次明文展示，服务端只存加盐 scrypt 哈希），并自动登录当前浏览器（`orbis_session` HttpOnly 签名 cookie，7 天）。
3. **登录**：之后打开控制台需输入该密码；连续 5 次输错锁定 30 秒。
4. **配对密码**：再配对新设备（Web 控制台或原生 App）必须提供当前密码；Relay `/v1/pairings` 层强制校验，错密码不会消耗配对码。
5. **轮换**：每次通过控制台配对成功都生成新密码，旧密码与所有旧登录会话立即失效；原生 App 配对不轮换密码（需在当前密码有效期内扫码）。
6. **重启**：密码与会话均为进程内存态，沙箱重启后需重新配对并设定新密码（与 Relay 内存态一致）。

原生 App 在配对页新增「配对密码（控制台配对后生成）」输入框，也支持 Intent extra `orbis_pairing_password` 预填；密码只驻留内存不落盘。

## 完成度与边界（诚实说明）

- ✅ Relay、鉴权、E2E 密码学、桥接服务骨架均已实测跑通。
- ✅ **真机端到端已打通（2026-12-23）**：云端纯 Relay + 本机编译注入的 Orbis Host + 临时网页客户端，完整走通配对（`pair-request`/`pair-accept`）→ `device.authenticate` → HS1/2/3 握手 → 加密命令 `session.list` → 收到 `session.list.result`。Host 日志确认 `[debug] 收到 session.list` 并回包。
- ✅ **两项核心功能已实测通过（详见 `docs/TEST-RESULTS.md`）**：历史对话读取（`session.catalog.query` 读到 11 条真实 Codex 历史 + `session.activate` 恢复指定会话）、新对话发起（`session.activate` + `target.type: "new"` 创建真实会话）。
- ✅ **聊天文本收发已实测通过**：`runtime.command` + `user_message` 发出后，Codex 经中转站真实回复「收到」，完整 `turn.started` / `message.delta` / `message.finished` / `turn.finished` 事件流到达客户端；临时网页可直接输入文字发消息。
- 客户端已复用上游 `EnvelopeReassembler` 处理 `piece` 分片帧，避免大消息 AEAD 误判。
- ✅ **原生 Android App 已实测打通（详见 `docs/ANDROID-TEST.md`）**：`android-app/` 补丁后的 App 通过 `X-Share-Code` 连入云端 Relay，完整走通配对 → E2E HS 握手 → Relay/P2P/LAN 路径协商 → 业务命令与加密帧双向收发，UI 正常进入主机主页。
- ✅ 手机 Web 控制台已升级为参考 DeepSeek App 的深浅双主题连续消息流界面，并补齐 `__wb_rsc` cookie / `X-Share-Code` / `?sharecode=` 三种鉴权入口兜底。
- 本项目是个人改造实验，非官方项目；上游升级后 vendored 协议需同步。

## 许可

改造代码 MIT；vendored 的 Orbis E2E/protocol 源码归上游作者所有（MIT），见各文件头注释与 `THIRD-PARTY-NOTICES.md`。
