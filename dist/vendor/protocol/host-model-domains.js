import { z } from "zod";
import { AgentKindSchema } from "./agent-kind.js";
// Public Host projections only: credentials, native configuration and private receipts never enter these values.
const id = z.string().min(1).max(1_024);
const count = z.number().int().nonnegative();
const availability = z.enum(["ready", "unknown", "unavailable"]);
export const HostIdentityStateSchema = z.strictObject({
    hostId: id, hostName: z.string().max(256), protocolVersion: z.number().int().positive(),
});
/**
 * DeepSeek Harness Desktop 接入分档（ADR-0076 DSH-DESKTOP-01）。安装、运行、可连接和版本不兼容分开表达：
 * `running` 是 Desktop 已在运行但没有 Orbis 可用的连接（例如不是由 Orbis 打开）；只有握手完成才是 `attached`。
 */
export const DshDesktopAttachSchema = z.strictObject({
    state: z.enum(["unsupported", "notInstalled", "closed", "running", "attached", "incompatible", "error"]),
    reason: z.string().min(1).max(256),
    version: z.string().min(1).max(64).nullable().optional(),
});
export const AgyDesktopAttachSchema = z.strictObject({
    state: z.enum(["unsupported", "notInstalled", "closed", "attached", "error"]),
    reason: z.string().min(1).max(256),
});
export const HostBackendsStateSchema = z.strictObject({
    backends: z.array(z.strictObject({
        kind: AgentKindSchema, ready: z.boolean(), launchable: z.boolean().nullable(), runtimeCount: count,
        reason: z.string().max(500).nullable(),
    })).max(16),
    agents: z.array(AgentKindSchema).max(16).optional(),
    launchableAgents: z.array(AgentKindSchema).max(16).optional(),
    codexDesktop: z.strictObject({
        state: z.enum(["unsupported", "notInstalled", "closed", "attached", "error"]), reason: z.string().min(1).max(256),
    }).nullable().optional(),
    dshDesktop: DshDesktopAttachSchema.nullable().optional(),
    agyDesktop: AgyDesktopAttachSchema.nullable().optional(),
});
export const HostWorkspacesStateSchema = z.strictObject({
    workspaces: z.array(z.strictObject({
        workspaceId: id, cwd: z.string().min(1).max(4_096), sessionCount: count,
        git: z.strictObject({
            availability, branch: z.string().max(1_024).nullable(), head: z.string().max(128).nullable(),
            repoRoot: z.string().max(4_096).nullable(),
        }),
    })).max(256),
    truncated: z.boolean(),
});
export const HostFilesStateSchema = z.strictObject({
    files: z.array(z.strictObject({
        fileId: id, runtimeId: id, fileName: z.string().min(1).max(512), size: count,
        mimeType: z.string().max(256).nullable(), sha256: z.string().max(128).nullable(), availability,
    })).max(500),
    truncated: z.boolean(),
});
export const HostSharedOperationSchema = z.strictObject({
    operationId: id, kind: z.enum(["session.activate", "session.archive", "provider.change"]),
    state: z.enum(["accepted", "running", "succeeded", "failed", "cancelled", "unknown"]),
    agentKind: AgentKindSchema.nullable(), sessionId: id.nullable(), startedAt: count, updatedAt: count,
});
export const HostOperationsStateSchema = z.strictObject({
    activationsPending: count, commandsPending: count,
    sync: z.strictObject({ records: count, pending: count, active: count, reservedBytes: count }),
    transfers: z.strictObject({ uploads: count, downloads: count }),
    retentionMs: z.number().int().positive(),
    items: z.array(HostSharedOperationSchema).max(256).optional(),
    truncated: z.boolean().optional(),
});
export const HostConnectionsStateSchema = z.strictObject({
    pairedDevices: count, connectedDevices: count,
    paths: z.array(z.strictObject({
        kind: z.enum(["lan", "relay"]), attachedDevices: count, activeDevices: count,
    })).max(2),
    relayState: z.string().min(1).max(64), sequenceChannels: count,
});
export const HostManagementStateSchema = z.strictObject({
    lifecycle: z.enum(["starting", "running", "stopping", "stopped"]),
    platform: z.string().min(1).max(64), nodeVersion: z.string().min(1).max(64),
    backends: z.array(z.strictObject({ kind: AgentKindSchema, installed: z.boolean().nullable(), version: z.string().max(128).nullable() })).max(16),
});
/** Credential presence/binding is not a successful remote authentication probe. */
export const HostProviderAuthenticationSchema = z.strictObject({
    availability, method: z.enum(["managed_account", "native_oauth", "api_key", "none", "unknown"]),
    credentialPresent: z.boolean().nullable(), bindingReady: z.boolean().nullable(),
    verified: z.boolean().nullable(),
});
/** Only the numeric quota contract is public; arbitrary script output is never forwarded. */
export const HostProviderUsageSchema = z.strictObject({
    availability: z.enum(["ready", "unknown"]), detail: z.string().max(256).nullable(),
    rows: z.array(z.strictObject({
        remaining: z.number().finite().nullable(), used: z.number().finite().nullable(), total: z.number().finite().nullable(),
    })).max(32).optional(),
    updatedAt: count.nullable().optional(), attemptedAt: count.nullable().optional(),
    error: z.enum(["query_failed"]).nullable().optional(),
});
export const HostProviderHealthSchema = z.strictObject({
    availability, circuits: z.array(z.strictObject({
        providerId: id, state: z.enum(["closed", "open", "half_open"]), failures: count,
        lastSuccessAt: count.nullable(), lastFailureAt: count.nullable(),
    })).max(64),
});
export const HostProviderRoutingSchema = z.strictObject({
    availability, enabled: z.boolean().nullable(), running: z.boolean().nullable(),
    failoverEnabled: z.boolean().nullable(), queue: z.array(id).max(64),
    activeRequests: count.nullable(), lastProviderId: id.nullable(),
    totalRequests: count.nullable(), successfulRequests: count.nullable(), failoverCount: count.nullable(),
    // Each request captures its provider once selected. Switching the default never rewrites that binding.
    requests: z.array(z.strictObject({
        requestId: id, providerId: id.nullable(), startedAt: count,
        routeProviderIds: z.array(id).max(64),
    })).max(32),
});
