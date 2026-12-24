import { z } from "zod";
/** ADR-0064 capability token advertising Host zero-config full-disk file workspace browse/preview/write support. */
export const HOST_FEATURE_SHARED_WORKSPACE = "host.workspace.v1";
/** Virtual path token representing the Windows drive-root listing (`C:\`, `D:\`, ...). */
export const SHARED_WORKSPACE_DRIVES_PATH = ":drives:";
/** Wire schema ceiling for entries in a single list response. */
export const SHARED_WORKSPACE_MAX_LIST_ENTRIES = 500;
/** Default directory / search slice returned by Host so large directories stay fast on weak links. */
export const SHARED_WORKSPACE_DEFAULT_LIST_LIMIT = 200;
/** Inline UTF-8 text full-read threshold; larger text files return bounded head+tail excerpts with `truncated: true`. */
export const SHARED_WORKSPACE_DEFAULT_TEXT_MAX_BYTES = 256 * 1024;
/** Safe inline binary read ceiling (1.5 MB -> ~2.0 MB Base64), staying well within mobile `msg` & inbound queue limits. */
export const SHARED_WORKSPACE_SAFE_INLINE_MAX_BYTES = 1536 * 1024;
export const SHARED_WORKSPACE_DEFAULT_BINARY_MAX_BYTES = SHARED_WORKSPACE_SAFE_INLINE_MAX_BYTES;
/** Single-message write ceiling from mobile to Host (8 MB). */
export const SHARED_WORKSPACE_MAX_WRITE_BYTES = 8 * 1024 * 1024;
export const SHARED_WORKSPACE_HARD_MAX_BYTES = 16 * 1024 * 1024;
export const SHARED_WORKSPACE_MAX_WRITE_BASE64_CHARS = 12 * 1024 * 1024;
export const SharedWorkspaceEntryKindSchema = z.enum(["directory", "file"]);
export const SharedWorkspacePreviewKindSchema = z.enum(["image", "text", "pdf", "html", "none"]);
export const SharedWorkspaceContentEncodingSchema = z.enum(["utf8", "base64"]);
export const SharedWorkspaceAnchorKindSchema = z.enum(["home", "desktop", "downloads", "documents", "root", "drive"]);
export const SharedWorkspaceSortSchema = z.enum(["name", "modified"]);
export const SharedWorkspaceDependencyKindSchema = z.enum([
    "image",
    "style",
    "script",
    "font",
    "data",
    "document",
    "media",
    "other",
]);
export const SharedWorkspaceDependencySchema = z.strictObject({
    reference: z.string().min(1).max(2048),
    path: z.string().min(1).max(4096),
    name: z.string().min(1).max(512),
    kind: SharedWorkspaceDependencyKindSchema,
    mimeType: z.string().min(1).max(128).optional(),
    sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    modifiedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    exists: z.boolean(),
    tooLargeForInline: z.boolean().optional(),
});
export const SharedWorkspaceRootSchema = z.strictObject({
    kind: SharedWorkspaceAnchorKindSchema,
    name: z.string().min(1).max(256),
    path: z.string().min(1).max(4096),
});
export const SharedWorkspaceEntrySchema = z.strictObject({
    name: z.string().min(1).max(512),
    path: z.string().min(1).max(4096),
    kind: SharedWorkspaceEntryKindSchema,
    sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    modifiedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    mimeType: z.string().min(1).max(128).optional(),
    previewKind: SharedWorkspacePreviewKindSchema,
    itemCount: z.number().int().nonnegative().max(1_000_000).optional(),
});
export const SharedWorkspaceRootsReadRequestSchema = z.strictObject({
    type: z.literal("host.shared_workspace.roots.read"),
    requestId: z.string().min(1).max(128),
});
export const SharedWorkspaceListRequestSchema = z.strictObject({
    type: z.literal("host.shared_workspace.list"),
    requestId: z.string().min(1).max(128),
    path: z.string().max(4096),
    query: z.string().max(256).optional(),
    offset: z.number().int().nonnegative().max(10_000_000).optional(),
    sort: SharedWorkspaceSortSchema.optional(),
});
export const SharedWorkspaceReadFileRequestSchema = z.strictObject({
    type: z.literal("host.shared_workspace.read_file"),
    requestId: z.string().min(1).max(128),
    path: z.string().min(1).max(4096),
    maxBytes: z.number().int().positive().max(SHARED_WORKSPACE_HARD_MAX_BYTES).optional(),
    thumbnailMaxPx: z.number().int().min(64).max(512).optional(),
});
export const SharedWorkspaceWriteFileRequestSchema = z.strictObject({
    type: z.literal("host.shared_workspace.write_file"),
    requestId: z.string().min(1).max(128),
    directoryPath: z.string().min(1).max(4096),
    fileName: z.string().min(1).max(255),
    encoding: SharedWorkspaceContentEncodingSchema,
    content: z.string().max(SHARED_WORKSPACE_MAX_WRITE_BASE64_CHARS),
    overwrite: z.boolean().optional(),
});
export const SharedWorkspaceRenameRequestSchema = z.strictObject({
    type: z.literal("host.shared_workspace.rename"),
    requestId: z.string().min(1).max(128),
    path: z.string().min(1).max(4096),
    newName: z.string().min(1).max(255),
});
export const SharedWorkspaceLocateRequestSchema = z.strictObject({
    type: z.literal("host.shared_workspace.locate"),
    requestId: z.string().min(1).max(128),
    path: z.string().min(1).max(4096),
    cwd: z.string().max(4096).optional(),
    sort: SharedWorkspaceSortSchema.optional(),
});
export const SharedWorkspaceDependenciesRequestSchema = z.strictObject({
    type: z.literal("host.shared_workspace.dependencies"),
    requestId: z.string().min(1).max(128),
    path: z.string().min(1).max(4096),
});
export const SharedWorkspaceRootsResultMessageSchema = z.strictObject({
    type: z.literal("host.shared_workspace.roots.result"),
    requestId: z.string().min(1).max(128),
    ok: z.boolean(),
    roots: z.array(SharedWorkspaceRootSchema).max(64),
    error: z.string().max(512).optional(),
});
export const SharedWorkspaceListResultMessageSchema = z.strictObject({
    type: z.literal("host.shared_workspace.list.result"),
    requestId: z.string().min(1).max(128),
    ok: z.boolean(),
    path: z.string().max(4096),
    parentPath: z.string().min(1).max(4096).optional(),
    query: z.string().max(256).optional(),
    offset: z.number().int().nonnegative().max(10_000_000).optional(),
    entries: z.array(SharedWorkspaceEntrySchema).max(SHARED_WORKSPACE_MAX_LIST_ENTRIES),
    totalEntries: z.number().int().nonnegative().max(10_000_000).optional(),
    truncated: z.boolean().optional(),
    sort: SharedWorkspaceSortSchema.optional(),
    error: z.string().max(512).optional(),
});
export const SharedWorkspaceReadFileResultMessageSchema = z.strictObject({
    type: z.literal("host.shared_workspace.read_file.result"),
    requestId: z.string().min(1).max(128),
    ok: z.boolean(),
    path: z.string().min(1).max(4096),
    name: z.string().min(1).max(512).optional(),
    mimeType: z.string().min(1).max(128).optional(),
    previewKind: SharedWorkspacePreviewKindSchema.optional(),
    sizeBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    modifiedAtMs: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    encoding: SharedWorkspaceContentEncodingSchema.optional(),
    content: z.string().optional(),
    sha256: z.string().max(128).optional(),
    truncated: z.boolean().optional(),
    tooLarge: z.boolean().optional(),
    error: z.string().max(512).optional(),
});
export const SharedWorkspaceWriteFileResultMessageSchema = z.strictObject({
    type: z.literal("host.shared_workspace.write_file.result"),
    requestId: z.string().min(1).max(128),
    ok: z.boolean(),
    directoryPath: z.string().min(1).max(4096),
    path: z.string().min(1).max(4096).optional(),
    entry: SharedWorkspaceEntrySchema.optional(),
    error: z.string().max(512).optional(),
});
export const SharedWorkspaceRenameResultMessageSchema = z.strictObject({
    type: z.literal("host.shared_workspace.rename.result"),
    requestId: z.string().min(1).max(128),
    ok: z.boolean(),
    path: z.string().min(1).max(4096),
    newPath: z.string().min(1).max(4096).optional(),
    entry: SharedWorkspaceEntrySchema.optional(),
    error: z.string().max(512).optional(),
});
export const SharedWorkspaceLocateResultMessageSchema = z.strictObject({
    type: z.literal("host.shared_workspace.locate.result"),
    requestId: z.string().min(1).max(128),
    ok: z.boolean(),
    kind: SharedWorkspaceEntryKindSchema.optional(),
    resolvedPath: z.string().min(1).max(4096).optional(),
    directoryPath: z.string().min(1).max(4096).optional(),
    parentPath: z.string().min(1).max(4096).optional(),
    entry: SharedWorkspaceEntrySchema.optional(),
    entries: z.array(SharedWorkspaceEntrySchema).max(SHARED_WORKSPACE_MAX_LIST_ENTRIES),
    totalEntries: z.number().int().nonnegative().max(10_000_000).optional(),
    truncated: z.boolean().optional(),
    sort: SharedWorkspaceSortSchema.optional(),
    error: z.string().max(512).optional(),
});
export const SharedWorkspaceDependenciesResultMessageSchema = z.strictObject({
    type: z.literal("host.shared_workspace.dependencies.result"),
    requestId: z.string().min(1).max(128),
    ok: z.boolean(),
    path: z.string().min(1).max(4096),
    dependencies: z.array(SharedWorkspaceDependencySchema).max(128),
    totalBytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    truncated: z.boolean().optional(),
    error: z.string().max(512).optional(),
});
