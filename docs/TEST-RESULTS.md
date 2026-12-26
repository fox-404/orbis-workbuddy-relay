# 端到端功能测试记录（2026-12-23）

## 测试环境

- 云端纯 Relay（固定站）：`https://orbis-workbuddy-relay.app.workbuddy.host/?sharecode=B3PFOZ6IUG`（WorkBuddy 站点部署，零知识转发；2026-12-24 23:31 起固定，不再更换）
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

## 原生 App 自动直连补丁实测（2026-12-25）

- 基线：`WGooold/Orbis` main `4382389` + `app/patches/orbis-workbuddy-autoconnect.patch`（7 个文件，含 4 个 Kotlin + 3 个 TS）。
- 环境：最新 `relay/server.js`（`e0052f9`，内存态降级）＋本地强制校验 `X-Share-Code` 的 HTTP/WS 网关模拟；Host 带 `ORBIS_SHARE_CODE` 启动；Android 模拟器 API 内用 `10.0.2.2` 访问宿主机网关。
- 云站核对：`https://orbis-workbuddy-relay.app.workbuddy.host/v1/diag` 带固定 sharecode 返回 200，`protocolVersion:19`、`hosts:1`、`storeMode:"cloud"`、`dialogCache.encrypted:true`。

| 检查项 | 结果 |
| --- | --- |
| `npx tsc -b` / `gradle assembleDebug` | ✅ 0 错误 / BUILD SUCCESSFUL，产物 `Orbis-WorkBuddy-debug.apk` |
| Host `pair --print-payload` 二维码含 `shareCode` | ✅ 非空且等于配置的网关分享码 |
| App 手动粘贴二维码 → Connect | ✅ `POST /v1/pairings -> 201`、`pair` 进程 rc=0 |
| Host `relay connected` 并识别 1 台已配对设备 | ✅ 设备切到中继后自动切 LAN 直连 |
| `WS /v1/device` 自动带 `X-Share-Code` | ✅ 网关日志 `sc=true`，无 403 |
| `am force-stop` 后重开 App | ✅ 直接进主界面显示 `DESKTOP-37H5VLS \| LAN`，不弹配对页，`AUTOCONNECT_OK` |

模拟器已停止、全局锁已释放；本地测试 Relay 与网关模拟进程已关闭，不影响固定站上的常驻 Host。

## Issue #1 遗留建议 1：过期配对码清理验证（2026-12-26）

对应 `fox-404/orbis-workbuddy-relay#1` §二.5 / §四.1：`relay/cloud.js` 新增 `pruneExpiredPairingCodes(now)`，`relay/server.js` 在启动恢复前与 `POST /v1/pairing-codes` 时调用。本地隔离验证（未触碰线上固定站与真实云数据库）：

| 检查项 | 结果 |
| --- | --- |
| 内存态端到端：发码 → 过期 → 再发码触发清理 → 换凭据 | ✅ `c1=201`、发码后 `pairingCodes=1`、过期后未触发清理仍为 1、再发码触发清理后 `pairingCodes=1`（仅新码）、过期码换凭据 401、新码 201、用后归 0 |
| 云态分支 mock SDK：2 条过期 + 1 条有效 | ✅ `pruneExpiredPairingCodes` 返回 2，云库仅剩 1 条有效，重复调用返回 0 |
| 云库删除复用既有 `.delete().eq('code_hash', hash)` | ✅ 不依赖未验证的批量比较操作符 |

Issue #1 其余两项遗留建议按设计边界未在本轮推进：手机端消费 `/v1/dialog-cache` 需 Android SDK 编译与真机验证（见 `docs/MAINTENANCE.md` §3），远程桌面需在带 `orbis-desktop-helper` 的真实桌面环境补测。
