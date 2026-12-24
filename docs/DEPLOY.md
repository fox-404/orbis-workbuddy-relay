# 部署到 WorkBuddy 云服务

## 一、部署桥接服务（手机端入口）

`bridge/` 依赖根目录的 `lib/`（vendored E2E 编译产物）和 `node_modules`。WorkBuddy 站点发布会自动 `npm install`，所以：

1. 把 `lib/` 纳入发布目录（它是编译产物，已提交到仓库；`tsconfig.json` 的 `outDir` 指向 `lib`，不要用 `dist/`，发布沙箱会排除 `dist/`）。
2. 确保 `package.json` 的 `start` 脚本指向 `node bridge/server.js`。
3. 发布命令（在本项目根目录执行站点发布）：
   - directory = 项目根目录
   - language = node
   - startCmd = `node bridge/server.js`
   - 发布后得到 `https://<域名>/?sharecode=XXX`

> 若发布工具只按根目录 `server.js` 识别入口，可在根目录加一个 `server.js` 转 `import('./bridge/server.js')`。

## 二、手机端鉴权

- 手机浏览器打开 `https://<域名>/?sharecode=XXX`。
- 网关下发 `__wb_rsc` cookie（`SameSite=None; Secure; Max-Age=2592000`），浏览器自动保存 30 天。
- 之后同源的 `/api/*` 请求自动带 cookie，无需在页面里处理 sharecode。
- 页面把 `?sharecode=` 参数透传给 `/api/connect`（作为 `X-Share-Code` 头兜底）。
- 若控制台与云端 Relay 是**两个不同的 WorkBuddy 应用**（sharecode 不互通），在配对页「云端 Relay 分享码」输入框填写 Relay 应用的分享码；也可在服务端注入环境变量 `ORBIS_RELAY_SHARE_CODE` 作为默认值。该值仅存于当次浏览器内存 / 服务端环境变量，不写入仓库或本地文件。

## 三、电脑端 Host

用 Orbis Node CLI Host（免编译）：

1. 安装上游 Orbis（Node 22）：`npm i -g @orbis/host`（若未发布则 clone 上游源码 `npm run build`）。
2. 配置 `~/.orbis/config.json`：
   ```json
   { "relayUrl": "wss://<Relay 域名>", "runtimeCredential": "<强随机串>" }
   ```
3. 运行 `orbis pair` 得到二维码文本，粘到手机控制台连接。
4. 运行 `orbis host` 常驻。
5. 若 Relay/Host 也部署在 WorkBuddy 站点，按 `../host/patch/X-Share-Code.md` 给 Host 的 WS 与 HTTP 请求加 `X-Share-Code` 头。

## 四、持久化（可选）

1. 激活 WorkBuddy 云服务，拿到 `publicConfig.endpoint` 与 `publishableKey`。
2. 用管理流程建表（SQL 见 `../relay/README.md`）。
3. 站点环境变量注入 `WB_CLOUD_ENDPOINT` / `WB_CLOUD_PUBLISHABLE_KEY`。
4. 未配置则 Relay 降级为内存态，重启需重新配对。
