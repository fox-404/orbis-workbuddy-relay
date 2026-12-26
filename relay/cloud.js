/**
 * WorkBuddy 云服务持久化适配层
 *
 * 用 @tencent-ai/workbuddy-cloud-sdk 的 database 模块存配对码、设备凭据（仅 SHA256 哈希）
 * 与应用层加密的对话快照（密文 blob，云端不解密、不持密钥）。
 * endpoint / publishableKey 通过环境变量注入（部署时设为环境变量，不写死在代码里）。
 *
 * 未配置环境变量时降级为内存态：Relay 重启后需重新扫码配对。
 * 表结构见 README.md。
 */
let cloud = null;
const memory = { pairingCodes: [], devices: [], dialogCache: new Map() };

const USE_CLOUD = Boolean(process.env.WB_CLOUD_ENDPOINT && process.env.WB_CLOUD_PUBLISHABLE_KEY);

if (USE_CLOUD) {
  try {
    const { createWorkBuddyCloud } = await import('@tencent-ai/workbuddy-cloud-sdk');
    cloud = createWorkBuddyCloud({
      endpoint: process.env.WB_CLOUD_ENDPOINT,
      publishableKey: process.env.WB_CLOUD_PUBLISHABLE_KEY,
    });
  } catch (e) {
    console.warn('云服务 SDK 加载失败，降级为内存态:', e.message);
    cloud = null;
  }
}

const TABLES = { pairing: 'orbis_pairing_codes', devices: 'orbis_devices', dialog: 'orbis_dialog_cache' };

export async function createStateStore() {
  return {
    mode: cloud ? 'cloud' : 'memory',

    async init() {
      if (!cloud) return;
      // 表由 management 流程预先创建（见 README）。这里只探测存在性，不执行 DDL。
      try {
        const results = await Promise.all([
          cloud.database.from(TABLES.pairing).select('code_hash').limit(1),
          cloud.database.from(TABLES.devices).select('cred_hash').limit(1),
          cloud.database.from(TABLES.dialog).select('cache_key').limit(1),
        ]);
        const err = results.find((r) => r.error)?.error;
        if (err) throw err;
        console.log('[relay] 云数据库已就绪 (cloud mode)');
      } catch (e) {
        console.warn('[relay] 云数据库不可用，降级为内存态:', e.message);
        cloud = null;
      }
    },

    async loadPairingCodes() {
      if (!cloud) return memory.pairingCodes;
      const { data } = await cloud.database.from(TABLES.pairing).select('code_hash,host_id,expires_at');
      return data ?? [];
    },
    async savePairingCode(row) {
      if (!cloud) { memory.pairingCodes.push(row); return; }
      await cloud.database.from(TABLES.pairing).upsert(row);
    },
    async deletePairingCode(hash) {
      if (!cloud) { memory.pairingCodes = memory.pairingCodes.filter(r => r.code_hash !== hash); return; }
      await cloud.database.from(TABLES.pairing).delete().eq('code_hash', hash);
    },
    // 同步清理过期配对码：内存 Map 与云库共用同一 expires_at 判据，
    // 保证 /v1/diag 的 pairingCodes 计数与持久层行数一致（Issue #1 遗留建议 1）。
    async pruneExpiredPairingCodes(now = Date.now()) {
      if (!cloud) {
        const before = memory.pairingCodes.length;
        memory.pairingCodes = memory.pairingCodes.filter(r => r.expires_at > now);
        return before - memory.pairingCodes.length;
      }
      const { data } = await cloud.database.from(TABLES.pairing).select('code_hash,expires_at');
      const expired = (data ?? []).filter(r => r.expires_at <= now).map(r => r.code_hash);
      for (const hash of expired) {
        await cloud.database.from(TABLES.pairing).delete().eq('code_hash', hash);
      }
      return expired.length;
    },

    async loadDevices() {
      if (!cloud) return memory.devices;
      const { data } = await cloud.database.from(TABLES.devices).select('cred_hash,device_id,host_id,name');
      return data ?? [];
    },
    async saveDevice(row) {
      if (!cloud) { memory.devices.push(row); return; }
      await cloud.database.from(TABLES.devices).upsert(row);
    },
    async deleteDevice(hash) {
      if (!cloud) { memory.devices = memory.devices.filter(r => r.cred_hash !== hash); return; }
      await cloud.database.from(TABLES.devices).delete().eq('cred_hash', hash);
    },

    // 应用层加密的对话快照：云端只存密文 blob，不解密也不持密钥
    async loadDialogCache(key) {
      if (!cloud) return memory.dialogCache.get(key) ?? null;
      const { data } = await cloud.database.from(TABLES.dialog)
        .select('cache_key,blob,updated_at,expires_at').eq('cache_key', key).limit(1);
      return data?.[0] ?? null;
    },
    async saveDialogCache(row) {
      if (!cloud) { memory.dialogCache.set(row.cache_key, row); return; }
      await cloud.database.from(TABLES.dialog).upsert(row);
    },
    async deleteDialogCache(key) {
      if (!cloud) { memory.dialogCache.delete(key); return; }
      await cloud.database.from(TABLES.dialog).delete().eq('cache_key', key);
    },
  };
}
