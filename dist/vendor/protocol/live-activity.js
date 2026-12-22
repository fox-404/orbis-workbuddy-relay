import { LIVE_ACTIVITY_EXTENDED_KINDS, LIVE_ACTIVITY_V1_WIRE_KINDS } from "./agent-catalog.js";
/** LA-COMPAT-01: v1 summaries reach released Relays and widgets without negotiation. */
export const LIVE_ACTIVITY_V1_WIRE_AGENT_KINDS = LIVE_ACTIVITY_V1_WIRE_KINDS;
export const LIVE_ACTIVITY_AGENT_KINDS = LIVE_ACTIVITY_EXTENDED_KINDS;
export function liveActivitySupportsAgent(kind) {
    return LIVE_ACTIVITY_AGENT_KINDS.includes(kind);
}
export function liveActivityV1AgentKind(kind) {
    return LIVE_ACTIVITY_V1_WIRE_AGENT_KINDS.includes(kind) ? kind : null;
}
export const LIVE_ACTIVITY_FRESHNESS_MS = 600_000;
