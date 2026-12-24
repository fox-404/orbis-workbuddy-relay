import { z } from "zod";
import { ALL_AGENT_EXTENSION_TARGETS, MANAGED_AGENT_EXTENSION_TARGETS } from "./agent-catalog.js";
import { AgentKindSchema } from "./agent-kind.js";
/** ADR-0101 / ADR-0064: negotiated Host <-> paired-device unified Skill & MCP management. */
export const AGENT_EXTENSIONS_FEATURE = "agent.extensions.v1";
export const AgentExtensionTargetSchema = z.enum(ALL_AGENT_EXTENSION_TARGETS);
export const ManagedExtensionTargetSchema = z.enum(MANAGED_AGENT_EXTENSION_TARGETS);
export const BOT_SKILL_TARGET_PREFIX = "bot:";
const BOT_ID_TARGET_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
export const BotSkillTargetSchema = z
    .string()
    .min(5)
    .max(68)
    .regex(/^bot:[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/, "bot skill target must be bot:<botId>")
    .transform((value) => value);
export function botSkillTargetId(botId) {
    const normalized = typeof botId === "string" ? botId.trim() : "";
    const id = normalized || "default";
    if (!BOT_ID_TARGET_PATTERN.test(id)) {
        throw new Error(`Invalid botId for skill target: ${id}`);
    }
    return `bot:${id}`;
}
export function parseBotIdFromSkillTarget(target) {
    if (!target || !target.startsWith(BOT_SKILL_TARGET_PREFIX))
        return null;
    const id = target.slice(BOT_SKILL_TARGET_PREFIX.length).trim();
    return BOT_ID_TARGET_PATTERN.test(id) ? id : null;
}
export function isBotSkillTarget(target) {
    return parseBotIdFromSkillTarget(target) !== null;
}
export const ManagedSkillTargetSchema = z.union([
    ManagedExtensionTargetSchema,
    BotSkillTargetSchema,
]);
export const SkillDeployModeSchema = z.enum(["auto", "symlink", "copy"]);
export const McpTransportKindSchema = z.enum(["stdio", "http", "sse"]);
export const AgentExtensionReloadEffectSchema = z.enum([
    "immediate",
    "next_session",
    "restart_required",
]);
export const AgentExtensionSyncStateSchema = z.enum([
    "synced",
    "disabled",
    "drifted",
    "conflict",
    "unmanaged",
    "target_missing",
    "remote_skipped",
    "unsupported",
]);
export const AgentExtensionSourceSchema = z.enum(["manual", "native-import", "cc-switch"]);
/** Distinguishes user-imported / third-party extensions ("user") from Agent / Host built-ins ("builtin"). */
export const AgentExtensionOriginSchema = z.enum(["user", "builtin"]);
export const ExtensionRevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const ExtensionIdSchema = z.string().min(1).max(128).refine((value) => value.trim().length > 0, "identifier must not be blank");
const RequestIdSchema = z.string().min(1).max(128);
export const AgentExtensionTargetInfoSchema = z.strictObject({
    target: AgentExtensionTargetSchema,
    agentKinds: z.array(AgentKindSchema).min(1).max(2),
    installed: z.boolean(),
    remote: z.boolean(),
    supportsMcp: z.boolean(),
    supportsSkills: z.boolean(),
    supportsSseMcp: z.boolean(),
    mcpReloadEffect: AgentExtensionReloadEffectSchema,
    skillReloadEffect: AgentExtensionReloadEffectSchema,
});
export const AgentExtensionTargetBindingSchema = z.strictObject({
    target: ManagedExtensionTargetSchema,
    enabled: z.boolean(),
    state: AgentExtensionSyncStateSchema,
    detail: z.string().max(512).optional(),
});
export const AgentSkillTargetBindingSchema = z.strictObject({
    target: ManagedSkillTargetSchema,
    enabled: z.boolean(),
    state: AgentExtensionSyncStateSchema,
    detail: z.string().max(512).optional(),
});
export const AgentExtensionBotTargetInfoSchema = z.strictObject({
    target: BotSkillTargetSchema,
    botId: z.string().min(1).max(64).regex(BOT_ID_TARGET_PATTERN),
    name: z.string().min(1).max(128),
    avatarId: z.string().min(1).max(32).nullable().optional(),
    specialty: z.string().max(256).nullable().optional(),
    isDefault: z.boolean(),
    enabled: z.boolean(),
    skillReloadEffect: AgentExtensionReloadEffectSchema,
});
export const AgentSkillSummarySchema = z.strictObject({
    id: ExtensionIdSchema,
    directory: ExtensionIdSchema,
    name: z.string().min(1).max(256),
    description: z.string().max(2_000).optional(),
    contentHash: z.string().regex(/^[a-f0-9]{64}$/),
    source: AgentExtensionSourceSchema,
    origin: AgentExtensionOriginSchema.optional(),
    repoUrl: z.string().max(1_024).optional(),
    installedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    updatedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    targets: z.array(AgentSkillTargetBindingSchema).max(48),
});
/**
 * Sanitized MCP summary safe for mobile E2EE projection.
 * Raw env values, HTTP header values, CLI arguments, and URL query credentials are never included.
 */
export const AgentMcpServerSummarySchema = z.strictObject({
    id: ExtensionIdSchema,
    name: z.string().min(1).max(256),
    transport: McpTransportKindSchema,
    endpointSummary: z.string().min(1).max(512),
    envKeys: z.array(z.string().min(1).max(128)).max(128),
    headerKeys: z.array(z.string().min(1).max(128)).max(128),
    description: z.string().max(2_000).optional(),
    homepage: z.string().max(1_024).optional(),
    docs: z.string().max(1_024).optional(),
    tags: z.array(z.string().min(1).max(64)).max(32),
    source: AgentExtensionSourceSchema,
    origin: AgentExtensionOriginSchema.optional(),
    updatedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    targets: z.array(AgentExtensionTargetBindingSchema).max(16),
});
export const AgentUnmanagedExtensionItemSchema = z.strictObject({
    kind: z.enum(["skill", "mcp"]),
    target: z.union([AgentExtensionTargetSchema, BotSkillTargetSchema]),
    id: ExtensionIdSchema,
    name: z.string().min(1).max(256),
    origin: AgentExtensionOriginSchema.optional(),
    transport: McpTransportKindSchema.optional(),
    description: z.string().max(1_024).optional(),
});
export const AgentExtensionsSnapshotSchema = z.strictObject({
    revision: ExtensionRevisionSchema,
    skillDeployMode: SkillDeployModeSchema,
    targets: z.array(AgentExtensionTargetInfoSchema).max(16),
    botTargets: z.array(AgentExtensionBotTargetInfoSchema).max(32).optional(),
    skills: z.array(AgentSkillSummarySchema).max(500),
    mcpServers: z.array(AgentMcpServerSummarySchema).max(500),
    unmanaged: z.array(AgentUnmanagedExtensionItemSchema).max(500),
});
export const AgentExtensionsReadSchema = z.strictObject({
    type: z.literal("agent.extensions.read"),
    requestId: RequestIdSchema,
});
export const AgentExtensionsSkillToggleSchema = z.strictObject({
    type: z.literal("agent.extensions.skill.toggle"),
    requestId: RequestIdSchema,
    skillId: ExtensionIdSchema,
    target: ManagedSkillTargetSchema,
    enabled: z.boolean(),
    expectedRevision: ExtensionRevisionSchema,
});
export const AgentExtensionsMcpToggleSchema = z.strictObject({
    type: z.literal("agent.extensions.mcp.toggle"),
    requestId: RequestIdSchema,
    serverId: ExtensionIdSchema,
    target: ManagedExtensionTargetSchema,
    enabled: z.boolean(),
    expectedRevision: ExtensionRevisionSchema,
});
export const AgentExtensionsResyncSchema = z.strictObject({
    type: z.literal("agent.extensions.resync"),
    requestId: RequestIdSchema,
    expectedRevision: ExtensionRevisionSchema,
    target: ManagedSkillTargetSchema.optional(),
});
export const AgentExtensionsSnapshotMessageSchema = z.strictObject({
    type: z.literal("agent.extensions.snapshot"),
    requestId: RequestIdSchema.optional(),
    snapshot: AgentExtensionsSnapshotSchema,
});
export const AgentExtensionsResultStatusSchema = z.enum(["applied", "unchanged", "conflict"]);
export const AgentExtensionsResultMessageSchema = z.strictObject({
    type: z.literal("agent.extensions.result"),
    requestId: RequestIdSchema,
    status: AgentExtensionsResultStatusSchema,
    message: z.string().max(512).optional(),
    snapshot: AgentExtensionsSnapshotSchema,
});
export const AgentExtensionsUpdateSchema = z.discriminatedUnion("type", [
    AgentExtensionsSnapshotMessageSchema,
    AgentExtensionsResultMessageSchema,
]);
