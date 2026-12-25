/**
 * WorkBuddy 云服务持久化适配层
 *
 * 用 @tencent-ai/workbuddy-cloud-sdk 的 database 模块存配对码与设备凭据。
 * endpoint / publishableKey 来自 workbuddy_cloud_service 激活后的 publicConfig，
 * 通过环境变量注入（部署时设为环境变量，不写死在代码里）。
 *
 * 未配置环境变量时降级为内存态：Relay 重启后需重新扫码配对。
 * 表结构见 README.md。
 */
let cloud = null;
const memory = { pairingCodes: [], devices: [] };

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

const TABLES = { pairing: 'orbis_pairing_codes', devices: 'orbis_devices' };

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
  };
}
