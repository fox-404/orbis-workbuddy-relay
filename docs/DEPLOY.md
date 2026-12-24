# 部署到 WorkBuddy 云服务（单应用合并入口）

## 一、一个应用、一个域名、一个 sharecode

根目录 `server.js` 是唯一入口：`attachRelay(server)` 把 Relay 的 HTTP / WS 路由和手机 Web 控制台挂在**同一个 `http.Server`、同一个端口**上。

```
                     https://<同一域名>/?sharecode=XXX
                                  │
        ┌─────────────────────────┼─────────────────────────┐
        │                         │                         │
  手机原生 App              手机浏览器控制台             电脑 Orbis Host
 X-Share-Code 头           __wb_rsc cookie            X-Share-Code 头
 /v1/pairings            /、/api/*                /v1/pairing-codes
 /v1/device (WS)          └─ 直连进程内 Relay ─┘   /v1/runtime (WS)
        └─────────────────────────┼─────────────────────────┘
                         同一个 Relay 内存/云状态
```

- 控制台只提供 `/`、`/api/*`；设备侧客户端通过 `ws://127.0.0.1:${PORT}` 直连**本进程内** Relay，不经过网关自环，也不存在跨应用 sharecode 不互通的问题。
- 原生 App 与电脑 Host 走公网域名，由服务端拦截器 / 客户端带 `X-Share-Code`，与控制台共用同一个 sharecode。
- `bridge/server.js` 保留为兼容入口（`import '../server.js'`），`npm start` 行为一致。

## 二、发布步骤

1. 依赖根目录 `lib/`（vendored E2E 编译产物，已提交；`tsconfig.json` `outDir` 为 `lib`，发布沙箱会排除 `dist/`）。
2. 在项目根目录执行站点发布：
   - directory = 项目根目录
   - language = node
   - startCmd = `node server.js`
   - 发布后得到 `https://<域名>/?sharecode=XXX`
3. 不要再单独发布 `relay/` 目录；独立 Relay 应用已下线，否则会出现两个 sharecode 对不上的问题。

## 三、手机端鉴权

- 手机浏览器打开 `https://<域名>/?sharecode=XXX`，网关下发 `__wb_rsc` cookie（`SameSite=None; Secure; Max-Age=2592000`），同源 `/api/*` 自动携带；页面同时把 `?sharecode=` 透传为 `X-Share-Code` 头兜底。
- 原生 Android App 在设置里填同一个 sharecode（或通过 Intent extra `orbis_share_code` 预填），`WorkBuddyRelayAuth` 拦截器对 `*.app.workbuddy.host` 的 HTTP 与 WS 握手统一追加 `X-Share-Code`。

## 四、电脑端 Host

1. 安装上游 Orbis（Node 22）：`npm i -g @orbis/host`（若未发布则 clone 上游源码 `npm run build`）。
2. 配置 `~/.orbis/config.json`：
   ```json
   { "relayUrl": "wss://<同一域名>", "runtimeCredential": "<强随机串>" }
   ```
3. 运行 `orbis pair` 得到二维码文本；Relay URL 就是控制台域名，不需要第二个分享码。
4. 把二维码文本粘到手机控制台（或原生 App 扫码），App 内置的 `X-Share-Code` 与控制台一致。
5. 运行 `orbis host` 常驻；WS 与 HTTP 请求按 `host/patch/X-Share-Code.md` 追加同一个 sharecode。

## 五、持久化（可选）

1. 激活 WorkBuddy 云服务，拿到 `publicConfig.endpoint` 与 `publishableKey`。
2. 用管理流程建表（SQL 见 `relay/README.md`）。
3. 站点环境变量注入 `WB_CLOUD_ENDPOINT` / `WB_CLOUD_PUBLISHABLE_KEY`。
4. 未配置则 Relay 降级为内存态，重启需重新配对。
