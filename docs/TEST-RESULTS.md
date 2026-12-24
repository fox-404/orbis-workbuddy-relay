# 端到端功能测试记录（2026-12-23）

## 登录与配对驱动动态强密码回归（2026-12-24）

新增 `auth.js`：首次配对后生成 16 位强密码（仅展示一次，服务端存加盐 scrypt 哈希），此后同时作为控制台登录密码与下一次配对密码；控制台每次配对成功即轮换密码并作废旧会话。

| 验证项 | 本地 | 云端 |
| --- | --- | --- |
| 首次无密码控制台可直接引导配对；配对成功返回强密码并下发 `orbis_session` HttpOnly 签名 cookie | ✅ | ✅ |
| 有密码后无会话访问 `/`、`/api/health` 返回 401；`/api/session` 返回 `hasPassword:true` | ✅ | ✅ |
| 登录：错密码 401、5 次失败限流；正确密码 200 + cookie；浏览器 cookie jar 同时保存 `__wb_rsc` 与 `orbis_session`，后续 `/api/health` 200 | ✅ | ✅ |
| Relay `/v1/pairings`：缺/错 `pairingPassword` 均返回 401 `invalid_pairing_password`，且**不消耗**配对码（同一码随后用正确密码仍 201） | ✅ | ✅ |
| 控制台 `/api/connect` 错误配对密码 401；正确密码完成 HS 握手后生成新密码，旧密码与旧会话立即失效、新密码与新会话有效 | ✅ | ✅ |
| 原生 Android App 带 `orbis_pairing_password` 与当前密码完成云端配对（`orbis pair` 成功、`orbis host relay connected`） | — | ✅（见 `docs/ANDROID-TEST.md`） |

## 单应用合并部署回归（2026-12-24）

入口：根目录 `server.js`（`attachRelay(server)` + Web 控制台同进程同端口），发布为**单个 WorkBuddy 应用** `https://orbis-wb-console.app.workbuddy.host/?sharecode=3XVTKCVZLA`。

| 验证项 | 结果 |
| --- | --- |
| 同域 `/api/health` 返回 `relay:"merged"`、`/` 返回控制台页面、`/v1/pairing-codes` 带 `X-Share-Code` 返回 201（无 sharecode 403） | ✅ |
| 云端 Host `/v1/pairing-codes` + `/v1/runtime` → Web 控制台 `/api/connect` 配对 → HS1/2/3 握手 → `/api/command` 加密帧到达 Host 并解密 | ✅ |
| 控制台 `/api/reconnect` 凭据重连 | ✅ |
| 原生 Android App（补丁版 Debug APK）以同一个 sharecode 连入同一域名：`orbis pair` 配对成功、App 进入主机主页（`DESKTOP-37H5VLS / LAN`）、`orbis host` `relay connected` 且 `hostId` 就绪 | ✅（见 `docs/ANDROID-TEST.md`） |

说明：此前单独发布的 `orbis-relay-wb` 属于历史测试产物，不再是本方案的组成部分；全部新链路只使用上面这一个应用和 sharecode。

## 测试环境

- 云端纯 Relay：`https://orbis-relay-wb.app.workbuddy.host/?sharecode=MHBBZRMUZK`（WorkBuddy 站点部署，零知识转发）
- 本机 Host：Orbis Node CLI（上游源码 + 两处补丁编译注入），`~/.orbis/config.json` 指向云端 Relay
- Codex 入口：`ORBIS_CODEX_ENTRY=C:/Users/fox/AppData/Local/OpenAI/Codex/bin/9ba5b172ef014cdf/codex.exe`
- 临时网页客户端：`http://localhost:3000/`（浏览器 UI + 本机 E2E 客户端，连云端 Relay）
- 已启用数据源：`codex`（Codex CLI）、`codexDesktop`（Codex Desktop）

## 链路验证

| 步骤 | 结果 |
| --- | --- |
| 真实 `orbis pair` 配对 | ✅ 设备落盘 `~/.orbis/devices.json` |
| 常驻 Host 连云端 Relay | ✅ `[host] relay connected` |
| 客户端 `device.authenticate` + HS1/2/3 | ✅ `ready` 事件，E2E 加密通道建立 |
| `session.list` 加密往返 | ✅ 收到 `session.list.result` |

## 功能 1：历史对话读取 ✅

1. `session.catalog.capabilities.request` → `session.catalog.capabilities`
2. `session.catalog.query`（`agentKind: null`, `archived: false`）→ `session.catalog.page`：**`totalSessions: 11`，返回 11 条真实 Codex 历史会话**（来自 `~/.codex/sessions`）
3. `session.history.capabilities.request` → `session.history.capabilities`
4. `session.activate` + `target: {type: "resume", sessionId, agentKind: "codex"}` → `session.activated`（`spawnMode: tui`），Host 日志 `Codex 会话已激活`
   - 注：第一条会话被桌面端占用时，Host 正确返回 `session_busy` 保护，换未占用会话即成功。

**结论**：历史会话列表读取 + 指定历史会话恢复，均通过。

## 功能 2：新对话发起 ✅

`session.activate` + `target: {type: "new", agentKind: "codex", cwd: "D:\\workbuddy工作文件夹\\2026-12-22-16-51-46"}` →

```json
{"type":"session.activated","requestId":"new-1","agentKind":"codex",
 "sessionId":"01a29eb1-608e-7073-9688-7cdd572992af","spawnMode":"tui"}
```

Host 日志：`Codex 会话已激活：01a29eb1-608e-7073-9688-7cdd572992af（cwd=D:\workbuddy工作文件夹\2026-12-22-16-51-46）`

**结论**：新对话发起成功，在指定工作目录创建了真实 Codex 会话。

## 功能 3：发送聊天文本并接收 Codex 回复 ✅

`runtime.command` + `command: {type: "user_message", text, messageId}`：

- 发送「回复两个字：收到」到新会话 `01a29eb1-...`
- 收到完整事件流：`turn.started` → `message.started`(user) → `message.finished`(user) → `message.started`(assistant) → `message.delta`("收到") → `message.finished`(assistant, content="收到") → `turn.finished`(outcome=completed, durationMs=7436)
- 0 个 error 事件（修复了 `piece` 分片帧重组：客户端此前把分片帧误送进 AEAD 解密，报 53 次 `decrypt_failed`；现复用上游 `EnvelopeReassembler`）

## 关键发现

- 上游 Host 启用 `codex` CLI 后端必须能找到 `codex.exe`（本机 Codex 桌面端自带，通过 `ORBIS_CODEX_ENTRY` 指定）；仅启用 `codexDesktop` 时，因缺少 Orbis 包装器，Host 无法接入桌面端会话。
- `agent.enablement.write` 可远程启用/禁用 agent（`codex`/`codexDesktop` 等），落盘 `~/.orbis/agent-enablement.json`。
- `session.activate` 的 `target` 是 discriminated union：`{type:"resume", sessionId, agentKind?}` 或 `{type:"new", agentKind, cwd}`。
- 云端 Relay 转发 `v2.frame` 必须补 `protocolVersion: 19`（strict schema），否则 Host 静默丢帧。
