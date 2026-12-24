import { z } from "zod";
const identity = z.string().min(1).max(256).refine(value => value.trim().length > 0, "Identifier must not be blank");
export const NotificationScopeSchema = z.strictObject({
    turnId: identity.optional(), requestId: identity.optional(), operationId: identity.optional(), commandId: identity.optional(),
});
export const NotificationInputSchema = z.strictObject({
    code: identity, occurrenceId: identity, scope: NotificationScopeSchema,
    severity: z.enum(["info", "warning", "error"]), message: z.string().min(1).max(4096)
        .refine(value => new TextEncoder().encode(value).length <= 4096, "Notification exceeds 4 KiB"),
    lifecycle: z.enum(["condition", "outcome"]),
    displayMs: z.number().int().min(1000).max(300_000).optional(),
}).refine(value => value.lifecycle === "outcome" || value.displayMs === undefined, "Conditions do not expire");
export const NotificationSourceEventSchema = z.strictObject({
    type: z.literal("notification.source"), producerEpoch: identity, sessionId: identity,
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), complete: z.boolean(),
    notifications: z.array(NotificationInputSchema).max(64),
    /** One-shot results are not replayed by a source baseline. */
    outcomes: z.array(NotificationInputSchema).max(64).optional(),
}).refine(value => value.notifications.every(item => item.displayMs === undefined)
    && (value.outcomes ?? []).every(item => item.lifecycle === "outcome" && item.displayMs !== undefined)
    && new Set([...value.notifications, ...(value.outcomes ?? [])].map(item => notificationKey(item))).size
        === value.notifications.length + (value.outcomes?.length ?? 0), "Invalid notification inventory");
export const ActiveNotificationSchema = NotificationInputSchema.safeExtend({
    notificationId: identity, producerEpoch: identity,
    createdAt: z.number().int().nonnegative(), updatedAt: z.number().int().nonnegative(),
    expiresAt: z.number().int().nonnegative().optional(), verification: z.enum(["confirmed", "unknown"]),
});
export const NotificationSnapshotSchema = z.strictObject({
    type: z.literal("notification.snapshot"), protocolVersion: z.number().int(),
    hostEpoch: identity, runtimeId: identity, sessionId: identity.nullable(),
    revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    complete: z.boolean(), verification: z.enum(["confirmed", "unknown"]),
    notifications: z.array(ActiveNotificationSchema).max(64),
    /** Host-verified removals remain authoritative even when the source inventory is unknown. */
    removedNotificationIds: z.array(identity).max(320),
}).refine(value => new TextEncoder().encode(JSON.stringify(value)).length <= 256 * 1024
    && new Set(value.notifications.map(item => item.notificationId)).size === value.notifications.length
    && !value.notifications.some(item => value.removedNotificationIds.includes(item.notificationId)), "Invalid notification view");
export function notificationKey(item) {
    return JSON.stringify([item.code, item.occurrenceId, item.scope.turnId, item.scope.requestId,
        item.scope.operationId, item.scope.commandId]);
}
/** Native diagnostics can be arbitrarily long. Bound display text before constructing an event. */
export function notificationMessage(value) {
    if (new TextEncoder().encode(value).length <= 4096)
        return value || "Unknown notification";
    let message = "";
    let bytes = 0;
    for (const character of value) {
        const size = new TextEncoder().encode(character).length;
        if (bytes + size > 4093)
            break;
        message += character;
        bytes += size;
    }
    return `${message}…`;
}
/** A source-owned, bounded current inventory. Host owns result expiration and device views. */
export class NotificationSource {
    epoch;
    sessionId;
    emit;
    #items = new Map();
    #overflow = new Map();
    #outcomes = new Set();
    #revision = 0;
    #complete = true;
    #untrackedOverflow = false;
    #batch = false;
    #pending = false;
    constructor(epoch, sessionId, emit) {
        this.epoch = epoch;
        this.sessionId = sessionId;
        this.emit = emit;
    }
    snapshot() {
        return { type: "notification.source", producerEpoch: this.epoch, sessionId: this.sessionId,
            revision: this.#revision, complete: this.#complete, notifications: [...this.#items.values()] };
    }
    announce() { this.emit(this.snapshot()); }
    batch(action) {
        if (this.#batch) {
            action();
            return;
        }
        this.#batch = true;
        try {
            action();
        }
        finally {
            this.#batch = false;
            if (this.#pending) {
                this.#pending = false;
                this.announce();
            }
        }
    }
    upsert(input) {
        const item = NotificationInputSchema.parse({ ...input, message: notificationMessage(input.message) });
        const key = notificationKey(item);
        if (JSON.stringify(this.#items.get(key)) === JSON.stringify(item))
            return;
        if (!this.#items.has(key) && this.#items.size >= 64) {
            if (this.#overflow.has(key))
                return;
            if (this.#overflow.size < 64)
                this.#overflow.set(key, { code: item.code, occurrenceId: item.occurrenceId });
            else
                this.#untrackedOverflow = true;
            this.#complete = false;
            this.#send();
            return;
        }
        this.#overflow.delete(key);
        this.#complete = !this.#untrackedOverflow && this.#overflow.size === 0;
        this.#items.set(key, item);
        this.#send();
    }
    resolve(code, occurrenceId) {
        let changed = false;
        for (const [key, item] of this.#items) {
            if (item.code === code && (occurrenceId === undefined || item.occurrenceId === occurrenceId)) {
                this.#items.delete(key);
                changed = true;
            }
        }
        for (const [key, item] of this.#overflow) {
            if (item.code === code && (occurrenceId === undefined || item.occurrenceId === occurrenceId)) {
                this.#overflow.delete(key);
                changed = true;
            }
        }
        this.#complete = !this.#untrackedOverflow && this.#overflow.size === 0;
        if (changed)
            this.#send();
    }
    outcome(input) {
        const item = NotificationInputSchema.parse({ ...input, message: notificationMessage(input.message), lifecycle: "outcome",
            displayMs: input.displayMs ?? (input.severity === "info" ? 8000 : 30_000) });
        const key = notificationKey(item);
        if (this.#outcomes.has(key))
            return;
        this.#outcomes.add(key);
        if (this.#outcomes.size > 256)
            this.#outcomes.delete(this.#outcomes.values().next().value);
        this.#send([item]);
    }
    #send(outcomes) {
        ++this.#revision;
        if (this.#batch && outcomes === undefined) {
            this.#pending = true;
            return;
        }
        this.emit({ ...this.snapshot(), ...(outcomes === undefined ? {} : { outcomes }) });
    }
}
