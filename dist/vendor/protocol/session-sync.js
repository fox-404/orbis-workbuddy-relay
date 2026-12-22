import { projectDisplayEntries } from "./display-entries.js";
import { WireTruncator } from "./wire-truncate.js";
export const SESSION_SYNC_DEFAULT_MAX_ENTRIES = 30;
export const SESSION_SYNC_TARGET_PAGE_BYTES = 32 * 1024;
export const SESSION_SYNC_PAGE_BYTES = 64 * 1024;
/** Independent ceiling for explicit session.entry.request full-content reads. */
export const SESSION_SYNC_MAX_BYTES = 1024 * 1024;
// A runtime.event wrapper has routing fields and a runtime ID (up to 256 Unicode characters).
export const SESSION_SYNC_WRAPPER_BYTES = 4096;
function branchPath(byId, leaf) {
    const reverse = [];
    const visited = new Set();
    let current = leaf;
    while (current !== null) {
        if (visited.has(current))
            return { path: reverse.reverse(), status: "cycle_detected" };
        visited.add(current);
        const entry = byId.get(current);
        if (entry === undefined) {
            return { path: reverse.reverse(), status: reverse.length === 0 ? "leaf_not_found" : "missing_parent" };
        }
        reverse.push(entry);
        current = entry.parentId;
    }
    return { path: reverse.reverse(), status: "complete" };
}
const TRUNCATOR = new WireTruncator();
export function prepareSessionSync(entries, sessionId, liveLeaf, options = {}) {
    // ADR-0038：超长文本在这条出口先按线路预算截断，再做页装配与字节判断。
    // 身份/版本字段来自原文，因此缓存键与 knownState 判断不受影响；按对象身份缓存，
    // 不可变条目只截断一次（ADR-0035 的引用复用是这里的成本前提）。
    entries = TRUNCATOR.entries(entries);
    const byId = new Map();
    for (const entry of entries) {
        if (byId.has(entry.entryId))
            throw new Error("duplicate_entry_id");
        byId.set(entry.entryId, entry);
    }
    const branch = branchPath(byId, liveLeaf);
    let status = branch.status;
    const boundedPrefix = status === "missing_parent" && options.sourceReady === true &&
        options.historyBoundaryParentId !== undefined && branch.path[0]?.parentId === options.historyBoundaryParentId;
    if (boundedPrefix)
        status = "complete";
    // 显示投影只算一次，每页只挑自己那几条：分页不会把同一段历史重复归一 N 遍。
    const display = projectDisplayEntries([...byId.values()], liveLeaf, {
        boundaryParentId: boundedPrefix ? options.historyBoundaryParentId : undefined,
    });
    const displayByEntryId = new Map();
    display.entries.forEach((entry, position) => {
        if (entry.entryId !== null)
            displayByEntryId.set(entry.entryId, { position, entry });
    });
    return { sessionId, liveLeaf, byId, path: branch.path, pathStatus: status, boundedPrefix, display, displayByEntryId };
}
/** Selects a bounded canonical range from prepared state. It never truncates, rewrites, or skips an Entry. */
export function selectPreparedSessionSync(prepared, request, turnTimings = [], source, historyBoundaryParentId) {
    const { sessionId, byId, path, display: displayProjection } = prepared;
    if (request.sessionId !== sessionId)
        throw new Error("session_mismatch");
    const range = request.range;
    if (range === undefined)
        throw new Error("session_sync_range_required");
    if (request.knownState !== undefined && range !== "preview")
        throw new Error("session_known_state_range_mismatch");
    // Keep the default response bounded for first paint; callers can request a larger history page
    // explicitly, subject to the byte limits below.
    const maxEntries = request.maxEntries ?? SESSION_SYNC_DEFAULT_MAX_ENTRIES;
    if (!Number.isSafeInteger(maxEntries) || maxEntries < 1 || maxEntries > 2000)
        throw new Error("invalid_max_entries");
    const targetLeafId = request.targetLeafId ?? prepared.liveLeaf;
    // 预处理绑定在一个 leaf 上；换 leaf 说明调用方用错了缓存，重新 prepare。
    if (targetLeafId !== prepared.liveLeaf)
        throw new Error("prepared_leaf_mismatch");
    const status = prepared.pathStatus;
    const boundedPrefix = prepared.boundedPrefix; // 页内显示批次：查表 + 按投影位置排序，O(页) 而不是过滤整份投影。
    const displayFor = (page) => {
        if (page.length === 0 || displayProjection.status !== "complete")
            return undefined;
        const hits = [];
        for (const entry of page) {
            const hit = prepared.displayByEntryId.get(entry.entryId);
            if (hit !== undefined)
                hits.push(hit);
        }
        if (hits.length === 0)
            return undefined;
        hits.sort((left, right) => left.position - right.position);
        return {
            projectionVersion: displayProjection.projectionVersion,
            entries: hits.map((hit) => hit.entry),
            windowStart: displayProjection.windowStart,
        };
    };
    let candidates = path;
    let rangeStatus = status;
    let mode = range === "history" ? "prepend" : "replace";
    let selection = range === "preview" ? "snapshot" : undefined;
    const known = request.knownState;
    // A head ID alone is not a live-state watermark. Only a complete source checkpoint and a
    // committed same-epoch client baseline permit content suppression.
    const conditional = range === "preview" && status === "complete" && source !== undefined &&
        source.version.ready && source.checkpoint.headCompleteness === "complete" &&
        source.checkpoint.inventoryComplete && source.live.complete &&
        source.checkpoint.head.leafId === targetLeafId && known?.epoch === source.version.epoch &&
        known.seq <= source.version.seq;
    if (conditional && known !== undefined && source !== undefined) {
        if (known.head.leafId === targetLeafId && known.seq === source.version.seq) {
            return {
                type: "session.snapshot", sessionId, syncId: request.syncId,
                range, selection: "unchanged", cursor: { leafId: targetLeafId }, targetLeafId,
                mode: "append", entries: [], turnTimings: [], hasOlder: false, complete: true,
                rangeStatus: "complete", source: source.version, checkpoint: source.checkpoint,
            };
        }
        if (known.seq < source.version.seq) {
            if (known.head.leafId === targetLeafId) {
                candidates = [];
                selection = "state";
                mode = "append";
            }
            else {
                const index = known.head.leafId === null ? -1 : path.findIndex(entry => entry.entryId === known.head.leafId);
                if (known.head.leafId === null || index >= 0) {
                    const suffix = path.slice(index + 1);
                    if (suffix.length <= maxEntries) {
                        candidates = suffix;
                        selection = "delta";
                        mode = "append";
                    }
                }
            }
        }
    }
    if (range === "history") {
        const boundary = request.beforeEntryId ?? null;
        const index = boundary === null ? path.length : path.findIndex((entry) => entry.entryId === boundary);
        candidates = status === "complete" && index >= 0 ? path.slice(0, index) : [];
        if (status === "complete" && index < 0)
            rangeStatus = "range_start_not_found";
    }
    else if (range === "catchup" && request.knownLeafId != null) {
        const knownPath = branchPath(byId, request.knownLeafId).path;
        const knownIds = new Set(knownPath.map((entry) => entry.entryId));
        const common = path.reduce((index, entry, candidate) => knownIds.has(entry.entryId) ? candidate : index, -1);
        if (common >= 0) {
            mode = "append";
            candidates = path.slice(common + 1);
        }
    }
    // A malformed path cannot be evidence for canonical storage, even if its tail is renderable.
    if (rangeStatus !== "complete")
        candidates = [];
    const backwards = range !== "catchup";
    const timingsByMessage = new Map();
    const unanchored = [];
    for (const timing of turnTimings) {
        if (timing.messageId === undefined)
            unanchored.push(timing);
        else
            timingsByMessage.set(timing.messageId, [...(timingsByMessage.get(timing.messageId) ?? []), timing]);
    }
    let timings = new Map((selection === "state" ? [] : unanchored).map((timing) => [timing.turnId, timing]));
    let selected = [];
    const response = (page, pageTimings) => {
        const remaining = candidates.length > page.length;
        const olderOutsideWindow = boundedPrefix && range !== "catchup" && selection !== "state" && selection !== "delta";
        const display = displayFor(page);
        return {
            type: "session.snapshot", sessionId, syncId: request.syncId,
            cursor: { leafId: targetLeafId }, mode, entries: page,
            ...(display === undefined ? {} : { display }),
            turnTimings: [...pageTimings.values()], range, targetLeafId,
            ...(range === "history" ? { beforeEntryId: request.beforeEntryId ?? null } : {}),
            hasOlder: backwards && (remaining || olderOutsideWindow),
            complete: rangeStatus === "complete" && !remaining && !olderOutsideWindow,
            rangeStatus: rangeStatus !== "complete" ? rangeStatus
                : remaining || olderOutsideWindow ? range === "history" ? "older_available" : "limit_reached" : "complete",
            ...(selection === undefined ? {} : { selection }),
            // All pages carry cache ownership. Only preview establishes head/live state.
            ...(source === undefined ? {} : { source: source.version }),
            ...(source === undefined || range !== "preview" ? {} : {
                live: source.live,
                checkpoint: source.checkpoint,
            }),
        };
    };
    const bytes = (snapshot) => Buffer.byteLength(JSON.stringify(snapshot), "utf8") + SESSION_SYNC_WRAPPER_BYTES;
    let snapshot = response(selected, timings);
    if (bytes(snapshot) > SESSION_SYNC_PAGE_BYTES)
        throw new Error("session_metadata_too_large");
    for (let index = 0; index < Math.min(candidates.length, maxEntries); index++) {
        const entry = candidates[backwards ? candidates.length - 1 - index : index];
        const next = backwards ? [entry, ...selected] : [...selected, entry];
        const nextTimings = new Map(timings);
        const message = entry.data.message;
        const messageId = message !== null && typeof message === "object" ? message.messageId : undefined;
        for (const id of [entry.entryId, ...(typeof messageId === "string" ? [messageId] : [])]) {
            for (const timing of timingsByMessage.get(id) ?? [])
                nextTimings.set(timing.turnId, timing);
        }
        const nextSnapshot = response(next, nextTimings);
        const size = bytes(nextSnapshot);
        if (size > SESSION_SYNC_PAGE_BYTES) {
            if (selected.length > 0)
                break;
            throw new Error("session_entry_too_large");
        }
        if (size > SESSION_SYNC_TARGET_PAGE_BYTES && selected.length > 0)
            break;
        selected = next;
        timings = nextTimings;
        snapshot = nextSnapshot;
        if (size > SESSION_SYNC_TARGET_PAGE_BYTES)
            break;
    }
    // Never label a truncated suffix as a complete incremental recovery. Existing cache-hole
    // paging can fill the ancestors of a bounded recovery snapshot without changing live state.
    if (selection === "delta" && !snapshot.complete) {
        return selectPreparedSessionSync(prepared, { ...request, knownState: undefined }, turnTimings, source, historyBoundaryParentId);
    }
    return snapshot;
}
/** 一次性调用（不做缓存的后端）：prepare + select。 */
export function selectSessionSyncSnapshot(entries, sessionId, liveLeaf, request, turnTimings = [], source, historyBoundaryParentId) {
    return selectPreparedSessionSync(
    // 一次性调用：请求可以显式指定 targetLeafId（旧行为），预处理要按那个 leaf 建。
    prepareSessionSync(entries, sessionId, request.targetLeafId ?? liveLeaf, {
        ...(historyBoundaryParentId === undefined ? {} : { historyBoundaryParentId }),
        ...(source === undefined ? {} : { sourceReady: source.version.ready }),
    }), request, turnTimings, source, historyBoundaryParentId);
}
export class SessionSyncPreparer {
    #cache;
    /** 条目集被替换/修正后调用；翻页不要调用。 */
    invalidate() {
        this.#cache = undefined;
    }
    select(input) {
        const target = input.request.targetLeafId ?? input.leafId;
        const key = [
            input.sessionId, target, input.leafId ?? "", input.entries.length,
            input.source?.version.epoch ?? "-", input.source?.version.ready ? 1 : 0,
            input.historyBoundaryParentId ?? "", input.revision ?? "",
        ].join("\u0000");
        if (this.#cache?.key !== key) {
            this.#cache = {
                key,
                prepared: prepareSessionSync(input.entries, input.sessionId, target, {
                    ...(input.historyBoundaryParentId === undefined ? {} : { historyBoundaryParentId: input.historyBoundaryParentId }),
                    ...(input.source === undefined ? {} : { sourceReady: input.source.version.ready }),
                }),
            };
        }
        return selectPreparedSessionSync(this.#cache.prepared, input.request, input.turnTimings ?? [], input.source, input.historyBoundaryParentId);
    }
}
