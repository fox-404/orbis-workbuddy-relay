# 业务命令格式（待与真实 Host 联调核对）

`bridge/device-client.mjs` 的 `sendCommand(payload, channel)` 把 `payload` 加密成 v2 帧发给 Host。payload 必须符合 Orbis Host 期望的设备命令格式。

已知上游协议里的相关 schema（来自 `vendor/protocol/index.ts`）：

- 输入类：`{ kind: "input", value: string }`（`AgentMessageInputSchema`）
- 审批/交互应答：见 `InteractionRequestSchema` / elicitation 相关
- 会话目录：`session.catalog` 等

**当前 Web 控制台示例发的是 `{ type: "input", text }`，这是占位格式，真机联调时需替换为上游实际接受的命令 envelope。** 核对方法：

1. 读上游 `packages/host/src/device-protocol.ts` / `device-session.ts` 中处理 `v2.frame` 的分支；
2. 对照 Android 端 `HostConnection.kt` 里 `sealAndSend` 发送的 payload 结构；
3. 在 `bridge/device-client.mjs` 的 `sendCommand` 里按同结构构造。

握手层（配对 / HS1-3 / E2eChannel）已按上游逐字节实现并通过本地互操作测试，因此只需对齐业务 payload 即可完成端到端控制。
