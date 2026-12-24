# 原生 Android App × WorkBuddy 云端 Relay 端到端测试（2026-12-23）

## 配对密码回归（2026-12-24）

云端控制台启用「配对驱动的动态强密码」后，Relay `/v1/pairings` 要求 `pairingPassword`。原生 App 同步改造：`WorkBuddyRelayAuth.pairingPassword` 仅驻留内存，`RelayClient.pair()` 在请求体透传该字段，配对页新增输入框并支持 Intent extra `orbis_pairing_password` 预填。

在单应用 `https://orbis-wb-console.app.workbuddy.host/?sharecode=3XVTKCVZLA` 上，用新构建的 Debug APK 携带当前强密码完成联调：

- `orbis pair --print-payload`：`[pair] 已配对设备 545f5800...`、`配对成功`，rc=0；
- `orbis host`：`relay connected`、`hostId=2859f52c... 已就绪`；
- App 主界面显示 `DESKTOP-37H5VLS | LAN`，无鉴权错误。

按设计，原生 App 配对不轮换控制台强密码；重新构建后 APK 见 `Orbis-WorkBuddy-debug.apk`。

## 测试目标

验证 `android-app/` 最小补丁后的原生 Orbis Android App 可通过 WorkBuddy 站点鉴权连入云端 Relay，完成配对、E2E 握手与业务命令收发，不依赖同网络、不安装 Tailscale/frp。

## 环境

| 组件 | 说明 |
| --- | --- |
| 云端 Relay | `wss://orbis-relay-wb.app.workbuddy.host`（WorkBuddy 站点部署，网关 `X-Share-Code` 鉴权） |
| 电脑端 Host | 上游 `WGooold/Orbis` Node CLI，注入 `X-Share-Code` 补丁后编译运行 |
| 手机端 | Android 11 模拟器，安装打过 `android-app/patches/workbuddy-auth.patch` 的 Debug APK |
| 分享码 | 每次由用户提供并仅在当次会话使用，不写入文档/代码/日志 |

## 实施过程与修复

1. `WorkBuddyRelayAuth.kt`：OkHttp application interceptor 仅对 `*.app.workbuddy.host` 的 HTTP 与 WebSocket 握手追加 `X-Share-Code`；分享码存 App 私有 SharedPreferences。
2. `RelayClient.kt` / `QrPairing.kt` / `RemoteViewModel.kt` / `MainActivity.kt`：规整 `relayUrl`、解析二维码内嵌凭据、配对页新增「WorkBuddy 云端分享码（可选）」输入框；支持通过 Intent extra `orbis_share_code` 与 `orbis_pair_json` 预填（等价于用户在输入框手动填写/粘贴）。
3. 测试驱动侧：配对 JSON 经 base64 落到模拟器后由 `/sdcard/start_orbis.sh` 展开为单个 `--es` 参数，绕开 adb shell 对 JSON 引号的二次解释与 IME 输入不稳定的问题。

## 关键结果

| 步骤 | 证据 | 结果 |
| --- | --- | --- |
| 云端 Relay 连接（Host） | `[host] relay connecting` → `[host] relay connected`；`hostId=2859f52c... 已就绪` | ✅ |
| App 鉴权（HTTP + WSS） | 无 403；`socket.connect relay=wss://orbis-relay-wb.app.workbuddy.host e2e=pair` | ✅ |
| 配对 | Host：`[pair] 已配对设备 510f951e...` / `配对成功`，rc=0；App：`e2e.pair.request_sent` → `e2e.pair.accepted` | ✅ |
| E2E 握手 | App：`e2e.hs.hs1_sent` 并完成 HS2/HS3；Host：`设备 510f951e... 的路径 无可用路径 → 中继 → P2P 直连 → LAN 直连` | ✅ |
| 路径与业务命令 | `lan.path ready`、`path.announced path=lan rttMs=2~7`；App 发出 `device.features`、`host.bot.read`、`session.catalog.capabilities.request`、`session.history.capabilities.request`、`agent.state.request`；Host 持续回包 `in type=v2.frame` | ✅ |
| 主界面 | `Agent / Chats / DESKTOP-37H5VLS / LAN / No sessions online / Remote desktop / Settings`（本机测试 Host 未配置 Codex 后端，故无在线会话；云端真机 Host 上会列出真实会话） | ✅ |

> 末尾 `lan.path down` / `host.offline` / `runtime_offline` 为测试结束主动停止 Host 所致，属预期。

## 单应用合并部署回归（2026-12-24）

原测试使用独立 Relay 应用 `orbis-relay-wb`。现已把 Relay 与 Web 控制台合并到**同一个 WorkBuddy 应用**，并复用上面的原生 App 补丁复测：

- 云端地址：`wss://orbis-wb-console.app.workbuddy.host`（控制台、App、Host 同域同 sharecode `3XVTKCVZLA`）
- Host 配置 `relayUrl` 改为上述域名，环境变量 `ORBIS_SHARE_CODE` 设为同一个值
- 通过 Intent extra `orbis_share_code` + `orbis_pair_json` 预填，模拟器点击 `Connect`
- 结果：`[pair] 已配对设备 9973c42b... / 配对成功` → Host `[host] relay connected`、`hostId=2859f52c... 已就绪` → App 主界面显示 `DESKTOP-37H5VLS / LAN / Remote desktop`；截图 `orbis_02_after_pair.png`

## 已知边界

- `orbis pair` 与 `orbis host` 不能同时运行（共用同一 runtimeId 会互踢）；正确顺序是先配对、再启动常驻 Host。
- 桥接 Web 控制台仍作备用手机端入口；原生 App 具备推送等原生体验，但需在真机安装 Debug APK（或后续签名 Release 包）。
