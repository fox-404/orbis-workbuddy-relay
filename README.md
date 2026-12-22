# Orbis × WorkBuddy 云服务中继改造

目标：把 [WGooold/Orbis](https://github.com/WGooold/Orbis) 的中继（Relay）换到 **WorkBuddy 云服务**，实现手机远程操控本机已配好中转站的 Codex 桌面端，不依赖局域网、不装 Tailscale/frp 之类额外软件。

> 状态：**调研 + 可行性验证完成，改造代码见各子目录**。手机原生 App 一环存在鉴权硬约束，见 [`docs/FINDINGS.md`](docs/FINDINGS.md)。

## 一、结论速览

| 环节 | 可行性 | 说明 |
| --- | --- | --- |
| WorkBuddy 站点部署 Node WebSocket 服务 | ✅ | 实测通过，单端口、反代域名、WSS 长连接稳定 |
| 云端 Relay 改造（裁剪状态依赖 + 云服务持久化） | ✅ | 代码在 [`relay/`](relay/) |
| 电脑 Host 改造（自定义 relayUrl + 鉴权头） | ✅ | 代码在 [`host/`](host/) |
| 手机原生 Orbis App 直连 WorkBuddy 站点 | ❌ | 硬编码 URL 拼接 + 无自定义 header，鉴权无解 |
| 手机端可行替代 | ✅ | Web 控制台 / 改 App 源码重编译，见 [`docs/MOBILE_OPTIONS.md`](docs/MOBILE_OPTIONS.md) |

## 二、关键实测证据

用最小 WebSocket 探针部署到 WorkBuddy 站点（`node` + `ws`，监听 `PORT`、绑定 `0.0.0.0`），得到域名后逐项验证：

**鉴权（WorkBuddy 站点对所有请求强制 sharecode）：**

| 请求形式 | 结果 |
| --- | --- |
| `https://域名/` 无 sharecode | 403 |
| `https://域名/?sharecode=XXX` | 200 |
| `wss://域名/v1/runtime?sharecode=XXX` | ✅ OPEN（路径在前、参数在后） |
| `wss://域名/v1/runtime` + 头 `X-Share-Code: XXX` | ✅ OPEN |
| `wss://域名/v1/runtime` + Cookie `__wb_rsc=...` | ✅ OPEN |
| `wss://域名/v1/runtime` 无鉴权 | 403 |
| 纯 sharecode 长连接 30 秒 | ✅ 保持 OPEN，心跳正常 |

**原生 App 的致命拼接：**

`RelayClient.kt` 里 WebSocket 地址是 `${relayUrl.trimEnd('/')}/v1/device`，HTTP 是 `${relayUrl.toHttpBase()}/v1/pairings`，OkHttp 请求不带任何自定义 header。于是：

- relayUrl 不带 sharecode → 拼出 `wss://域名/v1/device` → 403
- relayUrl 带 sharecode → 拼出 `wss://域名?sharecode=XXX/v1/device`，参数被解析成 `XXX/v1/device` → 403

6 种 URL 变体（fragment / 编码 / userinfo / 双斜杠 / 路径前缀 / 参数位置）全部实测，无解。详见 [`docs/FINDINGS.md`](docs/FINDINGS.md)。

## 三、目录结构

```
.
├── README.md                 本文件
├── docs/
│   ├── FINDINGS.md           完整实测证据链 + 硬约束分析
│   ├── ARCHITECTURE.md       改造后架构与协议
│   └── MOBILE_OPTIONS.md     手机端三条可行路径与代价
├── relay/                    云端 Relay（WorkBuddy 站点版）
│   ├── package.json
│   ├── server.js             裁剪版：无 SQLite/APNs/MCP/STUN，云服务持久化
│   └── README.md
├── host/                     电脑端 Host 改造
│   ├── config.example.json   relayUrl 指向 WorkBuddy 域名
│   ├── patch/X-Share-Code.md Host 加鉴权头的改动点
│   └── start-host.sh
└── probe/                    最小 WebSocket 探针（可复现实测）
    ├── package.json
    └── server.js
```

## 四、快速复现实测

```bash
cd probe
npm install
PORT=3000 node server.js
# 部署到 WorkBuddy 站点后，用 docs/FINDINGS.md 里的脚本逐项验证鉴权
```

## 五、相关

- 上游 Orbis：https://github.com/WGooold/Orbis （MIT）
- 本仓库为个人私有改造，仅保留改造代码与实测文档，不整体复制上游源码。
