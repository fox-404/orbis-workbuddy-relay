# 改造后架构

## 链路

```
手机（Web 控制台 / 改造版 App）
   │  WSS + sharecode 鉴权
   ▼
WorkBuddy 站点（云端 Relay，单端口 Node HTTP+WS）
   │  v2.frame 端到端加密转发，Relay 零知识
   ▼
电脑 Host（改造版 Orbis Host，relayUrl 指向 WorkBuddy 域名）
   │  本机 E2E 解密 → 驱动 Codex Desktop
   ▼
Codex 桌面端（保留用户自己的中转站 API 配置）
```

## 为什么 Relay 要裁剪

上游 `packages/relay` 依赖以下在 WorkBuddy Serverless 沙箱里跑不了或不需要的东西：

| 依赖 | 问题 | 改造 |
| --- | --- | --- |
| SQLite 遥测（`.telemetry.sqlite`） | 沙箱文件系统非持久、无本地库保证 | 去掉，或迁到 WorkBuddy 云数据库 |
| 文件态配对凭据（`stateFile`） | 重启丢状态 | 迁到 WorkBuddy 云数据库（用户已选持久化） |
| APNs 推送 | 需 Apple 私钥 + 出站网络 | 去掉（Web 控制台方案本就无推送） |
| MCP 隧道 / SNI / ACME | 监听额外端口（8444/443） | 去掉，沙箱只开单端口 |
| STUN  responder | 额外 UDP 端口 | 去掉（全走 Relay 中转，不需要 P2P） |
| 站点下载托管 | 需本地 downloads 目录 | 去掉 |

保留核心：HTTP `/v1/pairings`、`/v1/pairing-codes`，WS `/v1/runtime`、`/v1/device`，v2 帧按 `hdr.to` 路由，端到端加密不解密。

## 鉴权处理

WorkBuddy 站点反代层强制 sharecode。两端都加上：

- **Host**：WS 连接 `new WebSocket(url, { headers: { 'X-Share-Code': code } })`；HTTP 配对请求同加该头。relayUrl 填干净域名（不带 sharecode）。
- **手机 Web 控制台**：同源部署，URL 带 `?sharecode=XXX`，页面内 WS 用相对路径，浏览器自动带来源鉴权。
- **改造版 App**：见 `MOBILE_OPTIONS.md` 方案 A。

## 持久化（用户已选云服务）

用 WorkBuddy 云数据库存两类状态：

- `pairing_codes`：配对码 → hostId、过期时间；
- `devices`：设备凭证哈希 → deviceId、hostId、名称。

SDK：`@tencent-ai/workbuddy-cloud-sdk@dev`，`createWorkBuddyCloud({ endpoint, publishableKey })`，endpoint/key 来自 `publicConfig`（激活云服务后获得）。表结构见 `relay/README.md`。

## 协议版本

沿用上游 `PROTOCOL_VERSION`，Host/Relay/手机端必须用同版本，否则握手阶段 `protocol_version_mismatch` 直接拒绝。
