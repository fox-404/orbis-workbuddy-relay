# Host 端改造：加 sharecode 鉴权头

WorkBuddy 站点反代层支持 `X-Share-Code` 请求头鉴权（实测通过）。Host 端只要在两类请求上带上这个头即可连入。

上游源码位置：`WGooold/Orbis/packages/host/src/`。

## 已注入本机（2026-12-23 实测成功）

上游源码目录 `D:/workbuddy工作文件夹/2026-12-22-16-51-46/Orbis` 已应用两处补丁并编译，配置已写入 `C:\Users\fox\.orbis\config.json`：

```json
{
  "relayUrl": "wss://orbis-workbuddy-relay.app.workbuddy.host",
  "shareCode": "B3PFOZ6IUG",
  "runtimeCredential": "orbis-wb-relay-credential",
  "adminToken": "orbis-wb-relay-credential"
}
```

启动命令（需带 `ORBIS_SHARE_CODE`；当前由 `tray/launcher.js` 自动注入并守护）：

```bash
ORBIS_SHARE_CODE=B3PFOZ6IUG ORBIS_DISABLE_UPDATE_CHECK=1 \
  node packages/host/dist/cli.js host
```

实测结果：`[host] relay connected`，hostId `957e8019-036c-4b22-a453-796d33c8f755`；`requestPairingCode` 成功拿到云端配对码。

## 改动点 1：WS 连接（relay-client.ts）

`openWebSocket()` 当前：

```ts
const socket = new WebSocket(`${base}/v1/runtime`);
```

改为：

```ts
const headers: Record<string, string> = {};
if (process.env.ORBIS_SHARE_CODE) headers['X-Share-Code'] = process.env.ORBIS_SHARE_CODE;
const socket = new WebSocket(`${base}/v1/runtime`, { headers });
```

`ws` 库的 `WebSocket(url, options)` 支持 `options.headers`，改动仅此一处。

## 改动点 2：HTTP 配对请求（cli-pair.ts / HostService 内部）

所有对 Relay 的 HTTP 请求（`fetch`）加上头：

```ts
const headers: Record<string, string> = {};
if (process.env.ORBIS_SHARE_CODE) headers['X-Share-Code'] = process.env.ORBIS_SHARE_CODE;
await fetch(url, { ...init, headers: { ...init?.headers, ...headers } });
```

涉及端点：`/v1/pairing-codes`、`/v1/pairings`、`/healthz`。

**关键**：`/v1/pairing-codes` 的 runtime credential 必须用 `X-Orbis-Credential` 头传，不能用 `Authorization: Bearer`——WorkBuddy 网关会覆写 `Authorization`（实测服务端收到 `Bearer sit_...`）。`runtime.authenticate` 的凭证在 WS JSON 消息体内，无需改。

## 改动点 3：配置 relayUrl

`config.json`（状态目录，默认 `~/.orbis/config.json`）：

```json
{
  "relayUrl": "wss://你的应用域名.app.workbuddy.host",
  "runtimeCredential": "<自定一个强随机字符串>",
  "adminToken": "<可选，配对用>"
}
```

注意：relayUrl **不要**带 sharecode 或路径——`loadHostConfig()` 会 `replace(/\/$/, '')`，`openWebSocket` 再拼 `/v1/runtime`。鉴权统一走请求头。

## 环境变量

```bash
export ORBIS_SHARE_CODE=发布时链接里的 sharecode 值
```

## 验证

1. 电脑运行改造版 `orbis host`，日志应出现 `relay connected`；
2. 手机端按 `MOBILE_OPTIONS.md` 任一方案连入；
3. 配对后发一条极短任务，确认 Codex 桌面端收到并执行。
