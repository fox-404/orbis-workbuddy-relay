# 原生 Android App 改造（方案 A）

上游 Orbis 原生 App 无法直连 WorkBuddy 站点的原因见 [`docs/FINDINGS.md`](../docs/FINDINGS.md)：
配对二维码中的 `relayUrl` 不带鉴权，OkHttp 不带浏览器 `__wb_rsc` cookie，拼查询参数又会被 `/v1/device` 污染。

本目录提供最小补丁，使原生 App 通过 `X-Share-Code` 头接入 WorkBuddy 云端 Relay。已验证可无冲突适配上游 `origin/main`（`4382389`，`v0.1.36` 之后 4 个提交；`PROTOCOL_VERSION = 19`，Android `0.1.67`）。

## 改动点

| 文件 | 改动 |
| --- | --- |
| `WorkBuddyRelayAuth.kt`（新增） | 只给 `*.app.workbuddy.host` 的 HTTP 与 WS 握手请求追加 `X-Share-Code` 头；解析 `relayUrl` 中的 `?sharecode=`；分享码保存在 App 私有 SharedPreferences；当前动态配对密码只驻留内存 |
| `RelayClient.kt` | 默认 OkHttp 客户端装载鉴权拦截器；`pair()`/`connect()` 规整 relayUrl；`/v1/pairings` 请求体透传 `pairingPassword`，并映射 `invalid_pairing_password` 提示 |
| `QrPairing.kt` | 支持 v2 二维码里的 `shareCode` 字段或 relayUrl 内嵌 `?sharecode=` |
| `RemoteViewModel.kt` | 初始化鉴权配置；配对成功时持久化二维码携带的分享码 |
| `MainActivity.kt` | 配对页新增「WorkBuddy 云端分享码（可选）」与「配对密码（控制台配对后生成）」输入框，普通 Orbis 中继留空即可；支持外部 Intent extra `orbis_share_code` / `orbis_pairing_password` / `orbis_pair_json` 预填 |

## 构建

```bash
git clone --depth 1 https://github.com/WGooold/Orbis.git
python orbis-workbuddy-relay/android-app/apply_patch.py Orbis
cd Orbis/android
# local.properties 配置 sdk.dir 与 org.gradle.java.home（JDK 17）
./gradlew assembleDebug
# 产物：app/build/outputs/apk/debug/app-debug.apk
```

## 使用

1. 云端 Relay 与电脑端 Host 保持运行（Host 配置见 `host/patch/X-Share-Code.md`）。
2. 手机 App 打开配对页，在「WorkBuddy 云端分享码」填入云端链接里的 `sharecode` 值；若控制台已完成过配对，还须在「配对密码」填入当前强密码（首次配对留空）。
3. 扫描电脑端 `orbis pair` 生成的二维码（或在「手动输入」粘贴二维码 JSON）。
4. 配对完成后，App 重启也会自动带该分享码重连云端 Relay。

> 分享码是访问凭据，按个人偏好只保存在 App 私有目录，不写入文档、日志或代码库。

## 端到端测试记录

见 [`docs/ANDROID-TEST.md`](../docs/ANDROID-TEST.md)。
