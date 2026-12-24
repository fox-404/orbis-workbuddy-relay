# 实测发现：Orbis × WorkBuddy 云服务中继

记录时间：2026-12-22
环境：Windows 11 / Node v22.23.4 / npm 10.9.9 / Git Bash

## 0. 问题定义

用户本机 Codex 桌面端使用第三方 API 中转站，无法用官方 ChatGPT 账号登录，因此官方 ChatGPT Remote Control（手机 App 扫码控制桌面 Codex）不可用。需求：

1. 用 WorkBuddy 云服务做中继，手机和电脑无需在同一网络；
2. 手机 App 直连电脑，不装 Tailscale / frp 等外接软件；
3. 控制的是本机现有的 Codex 桌面端会话。

选定上游项目 `WGooold/Orbis`（支持 Codex CLI/Desktop、Windows/macOS Host、原生 iOS/Android App、可自建 Relay、端到端加密，MIT）。

## 1. 上游架构（读源码确认）

- **Relay**（`packages/relay`）：单端口 HTTP + WebSocket 服务，`PORT` 环境变量、绑定 `0.0.0.0`。WS 端点：`/v1/runtime`（Host）、`/v1/device`（手机）。带 SQLite 遥测、APNs 推送、MCP 隧道、STUN、文件态配对凭据。
- **Host**（`packages/host` 的 Node CLI）：`relay-client.ts` 里 `new WebSocket(`${base}/v1/runtime`)`，配置从 `config.json` 或 `ORBIS_RELAY_URL` 读，`relayUrl` 去掉尾部斜杠。
- **Windows Host**（`packages/windows-host`，C++/Qt）：设置里原生支持填 `wss://` 自定义中继（默认 `wss://orbising.com/relay`），`validRelay()` 校验。
- **手机 App**（`android/app/src/main/java/com/orbising/orbis/RelayClient.kt`）：
  - WS：`Request.Builder().url("${device.relayUrl.trimEnd('/')}/v1/device").build()`，**无 addHeader**；
  - HTTP：`${relayUrl.toHttpBase()}/v1/pairings` 等，`toHttpBase()` 只做 `wss→https` 替换；
  - 配对二维码 payload 自带 `relayUrl`：`encodePairingQrText({v:1, relayUrl, code})`。
- **结论**：Host 端原生支持自定义 relayUrl（几乎不用改）；手机 App 的 relayUrl 来自二维码，也不用改配置——但鉴权机制挡住了它。

## 2. WorkBuddy 站点能力验证

部署最小探针（`probe/`）：Node HTTP 服务，`server.listen(PORT, '0.0.0.0')`，`WebSocketServer` 挂在 `/` 的 `upgrade` 上。

发布命令效果：
```
workbuddy_sites_deploy
  directory = probe/
  language  = node
  appName   = Orbis中继探针
  → https://orbis-ws-probe.app.workbuddy.host/?sharecode=XXXXXX
```

### 2.1 HTTP 鉴权

| 请求 | 结果 |
| --- | --- |
| `GET /healthz`（无 sharecode） | 平台拦截，返回 `{"code":200,"msg":"Health Checked","data":"Pod alive"}` |
| `GET /foo`（无 sharecode） | 403 |
| `GET /foo?sharecode=XXX` | 200，返回我的服务内容 `ws-probe` |
| `GET /foo` + 头 `X-Share-Code: XXX` | 200 |
| `GET /foo` + Cookie `__wb_rsc=<值>` | 200 |

说明：网关在反代层鉴权，支持三种方式：URL 查询参数、请求头、Cookie。

### 2.2 WebSocket 鉴权

| 连接方式 | 结果 |
| --- | --- |
| `wss://域名/v1/runtime?sharecode=XXX` | ✅ OPEN |
| `wss://域名/v1/runtime` + 头 `X-Share-Code: XXX` | ✅ OPEN |
| `wss://域名/v1/runtime` + Cookie `__wb_rsc=<值>` | ✅ OPEN |
| `wss://域名/v1/runtime`（无鉴权） | 403 unexpected-response |
| 带 sharecode 长连 30 秒无 cookie | ✅ 保持 OPEN，服务端可 ping |

说明：**WebSocket 可透传，鉴权方式与 HTTP 一致**。云端 Relay 部署可行。

### 2.3 鉴权参数位置（关键）

| URL | 结果 |
| --- | --- |
| `?sharecode=XXX` + 路径在参数后：`wss://域名?sharecode=XXX/v1/runtime` | 403 |
| 路径在前、参数在后：`wss://域名/v1/runtime?sharecode=XXX` | ✅ |
| `wss://域名//v1/runtime?sharecode=XXX`（双斜杠） | ✅ |
| `wss://域名/bridge/v1/runtime?sharecode=XXX`（路径前缀） | ✅ |
| `wss://域名/XXX/v1/runtime`（sharecode 当路径段） | 403 |
| fragment：`wss://域名/v1/runtime?sharecode=XXX#/v1/runtime` | 客户端抛错（URL 含 fragment） |

规律：**sharecode 必须是查询参数，且出现在路径之后**。

### 2.4 网关覆写 Authorization 头（2026-12-23 实测）

部署纯 Relay 后联调 `/v1/pairing-codes` 返回 401。加临时诊断端点（仅回哈希前缀）确认：

- 客户端发 `Authorization: Bearer orbis-wb-relay-credential`，服务端收到 `Bearer sit_r...`（网关自己的令牌），哈希 `af6ec3bd8283` ≠ 期望 `68aa606c1d59`；
- `envPresent: false`，说明沙箱未注入环境变量，默认值生效。

结论：**WorkBuddy 网关覆写 `Authorization` 头**，共享凭证不能走这个头。改用自定义头 `X-Orbis-Credential` 后 201 通过。WS 的 `runtime.authenticate` 凭证在 JSON 消息体内，不受影响。

### 2.5 纯 Relay 云端联调结果（2026-12-23）

> 以下为 2026-12-23 首次部署的历史记录；旧站已于 2026-12-24 因平台删除应用而失效，固定站为 `https://orbis-workbuddy-relay.app.workbuddy.host/?sharecode=B3PFOZ6IUG`（见 `docs/MAINTENANCE.md`）。

部署目录 `relay/`，域名 `https://orbis-relay-wb.app.workbuddy.host/?sharecode=MHBBZRMUZK`，8 步全通：

1. `POST /v1/pairing-codes`（`X-Orbis-Credential`）→ 201 拿到配对码
2. `POST /v1/pairings` → 201 拿到 deviceId + credential
3. Host `wss://域名/v1/runtime`（`X-Share-Code` 头）→ OPEN
4. `runtime.authenticate` → `runtime.ready`
5. 设备 `wss://域名/v1/device`（`X-Share-Code` 头）→ OPEN
6. `device.authenticate` → `device.ready`
7. 设备→Host `v2.frame` 转发成功（密文原样）
8. Host→设备 `v2.frame` 转发成功（密文原样）

云端只做按 `hdr.to` 的零知识转发，符合「云服务中转」设计。

## 3. 原生 App 的硬约束（不可行证明）

手机 App 拼接（`RelayClient.kt`）：

```
WS:   ${relayUrl.trimEnd('/')}/v1/device
HTTP: ${relayUrl.toHttpBase()}/v1/pairings
```

Relay URL 由 Host 写进配对二维码，App 扫码读出后原样使用。要让 App 连上 WorkBuddy 站点，只有两种 relayUrl 填法：

1. **不带 sharecode**：拼出 `wss://域名/v1/device`，无鉴权 → 403。
2. **带 sharecode**（`wss://域名?sharecode=XXX`）：拼出 `wss://域名?sharecode=XXX/v1/device`。用 WHATWG URL 解析：
   - pathname = `/`
   - search = `?sharecode=XXX/v1/device`
   - `sharecode` 参数值 = `XXX/v1/device`（被污染）→ 403。

App 不带自定义 header（无法用 `X-Share-Code`），OkHttp 也不保存/发送网关的 `__wb_rsc` cookie（GET 页面实测未种下可用 cookie）。6 种 URL 变体全部实测无解。

**结论**：原生 Orbis App 无法通过 WorkBuddy 站点的鉴权连入，这是两套系统鉴权设计的结构性冲突，不是配置问题。

## 4. 可行的改造方向

见 [`MOBILE_OPTIONS.md`](MOBILE_OPTIONS.md)。简要：

- **A. 改 App 源码重编译**：让 RelayClient 把 sharecode 作为 `X-Share-Code` 头发出，或拼 URL 时把参数放到路径后。Android 源码在手，但本机无 Android SDK；iOS 无法在 Windows 编译。
- **B. Web 控制台**：自写手机浏览器可开的控制台，用 URL query 带 sharecode，走 WorkBuddy 站点同源鉴权，两端都能连。
- **C. 放弃 WorkBuddy 中转**：退回 Orbis 官方 relay，原生 App 直接可用，但不满足"云服务中转"要求。

## 5. 附：探针源码

见 `../probe/server.js`。部署后可用以下 Node 脚本验证鉴权（把域名和 sharecode 换成实际值）：

```js
const WebSocket = require('ws');
const cases = [
  ['path + query', 'wss://域名/v1/runtime?sharecode=XXX', {}],
  ['header', 'wss://域名/v1/runtime', { headers: { 'X-Share-Code': 'XXX' } }],
  ['no auth', 'wss://域名/v1/runtime', {}],
];
for (const [name, url, opts] of cases) {
  const ws = new WebSocket(url, opts);
  ws.on('open', () => { console.log(name, 'OPEN'); ws.terminate(); });
  ws.on('unexpected-response', (_, r) => console.log(name, 'HTTP', r.statusCode));
  ws.on('error', e => console.log(name, 'ERR', e.message));
}
```
