# 云端 Relay（WorkBuddy 站点版）

裁剪版 Orbis Relay，适配 WorkBuddy 单端口 Serverless 沙箱。

## 环境变量

| 变量 | 必填 | 说明 |
| --- | --- | --- |
| `PORT` | 否 | 监听端口，默认 3000（WorkBuddy 部署自动注入） |
| `ORBIS_RUNTIME_CREDENTIAL` | 是 | Host 认证凭据，与 Host `config.json` 的 `runtimeCredential` 一致 |
| `ORBIS_ADMIN_TOKEN` | 否 | 管理员配对凭据 |
| `ORBIS_PAIRING_TTL_MS` | 否 | 配对码有效期，默认 1800000（30 分钟） |
| `WB_CLOUD_ENDPOINT` | 否 | WorkBuddy 云数据库 endpoint（激活云服务后从 publicConfig 获得） |
| `WB_CLOUD_PUBLISHABLE_KEY` | 否 | WorkBuddy 云数据库 publishableKey |
| `ORBIS_SHARE_CODE` | 否 | 仅本地调试用；部署到 WorkBuddy 时由反代层处理，服务本身不需要 |

**凭证头的重要约束**：WorkBuddy 站点网关会**覆写 `Authorization` 头**（服务端收到的是网关自己的 `Bearer sit_...`），因此 Host 申请配对码时必须用自定义头 `X-Orbis-Credential: <ORBIS_RUNTIME_CREDENTIAL>`，不能用 `Authorization: Bearer`。本地直连仍兼容 `Authorization: Bearer`。WS 的 `runtime.authenticate` 凭证放在 JSON 消息体里，不受影响。

## 本地运行

```bash
npm install
ORBIS_RUNTIME_CREDENTIAL=test-secret PORT=3000 node server.js
curl localhost:3000/healthz
```

## 部署到 WorkBuddy 云服务

1. 激活云服务，拿到 publicConfig 的 `endpoint` 和 `publishableKey`；
2. 创建三张表（见下）；
3. 用站点发布工具部署本目录，语言 `node`，入口 `server.js`；
4. 发布后得到 `https://域名/?sharecode=XXX`，把域名和 sharecode 分别交给 Host 和手机端。

## 云数据库表结构

```sql
create table orbis_pairing_codes (
  code_hash text primary key,
  host_id text not null default '',
  expires_at bigint not null
);

create table orbis_devices (
  cred_hash text primary key,
  device_id text not null,
  host_id text,
  name text not null
);

-- 应用层加密的对话快照（云端只存密文 blob，不解密、不持密钥）
create table orbis_dialog_cache (
  cache_key text primary key,
  blob text not null,
  updated_at bigint not null,
  expires_at bigint not null
);
```

三表需开启 RLS 并授予 service 读写（按 WorkBuddy 云服务的 management 流程创建）。若未配置云数据库环境变量，服务自动降级为内存态：重启后需重新扫码配对。

**过期配对码清理**：Relay 启动时以及每次 `POST /v1/pairing-codes` 时，都会调用 `cloud.js` 的 `pruneExpiredPairingCodes(now)`，把 `expires_at <= now` 的行从内存 Map 与云数据库 `orbis_pairing_codes` 同步删除（内存态下同步过滤 `memory.pairingCodes`），保证 `/v1/diag` 的 `pairingCodes` 计数与持久层行数一致，不再残留过期行（对应 Issue #1 遗留建议 1）。

## 端到端加密与对话快照缓存

本 Relay 只按 `v2.frame` 的 `envelope.hdr.to` 路由，**不解密 `ct`**。Host 与手机端之间的 E2E 由上游 `@orbis/e2e` 负责，协议版本必须与 Host 一致。

`/v1/dialog-cache` 提供「应用层加密快照」以加快冷启动读写：

- 写入（`PUT`）：仅本机 Host 凭证可上传 `blob`，上限 512 KB、TTL 7 天；
- 读取（`GET`）：已配对设备凭设备凭据或本机 Host 凭证读取同一 host 的密文；
- 密钥由 `~/.orbis/web-test-client.json` 的 `pskRoot` 经 HKDF-SHA256 派生，只存在本机两端；云端存储的始终是 AES-256-GCM 密文，不持有解密密钥。
- 本机同步器 `tray/dialog-cache.js`（启动 3 秒后 + 每 60 秒按变化增量）负责提取最近 Codex 会话并加密上传；`/v1/diag` 的 `dialogCache` 字段显示密文大小与更新时间。
